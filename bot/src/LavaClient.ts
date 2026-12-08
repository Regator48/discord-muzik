import { type ClientOptions, GatewayIntentBits, Options, Sweepers } from "discord.js";
import { env } from "./env";
import Lavamusic from "./structures/Lavamusic";
import logger from "./structures/Logger";
import { setupAntiCrash } from "./utils/ProcessHandlers";

const { MessageContent, GuildVoiceStates, GuildMessages, Guilds } = GatewayIntentBits;

/**
 * Graceful shutdown: leave voice channels on purpose. An abrupt exit leaves an
 * orphaned voice session on Discord's side; Discord then keeps recycling that
 * dead session's token on every new join and the voice server answers 4006
 * ("Session is no longer valid") forever.
 */
function registerShutdown(client: Lavamusic): void {
	let done = false;
	const shutdown = async (signal: string) => {
		if (done) return;
		done = true;
		logger.warn(`[process] ${signal} received — leaving voice channels cleanly`);
		try {
			const players = [...(client.manager?.players?.values() ?? [])];
			await Promise.race([
				Promise.allSettled(
					players.map((player) =>
						Promise.resolve(player?.disconnect?.(true)).catch(() => undefined),
					),
				),
				new Promise((resolve) => setTimeout(resolve, 1500)),
			]);
		} catch (error) {
			logger.warn(`[process] shutdown cleanup failed: ${error}`);
		}
		setTimeout(() => process.exit(0), 150);
	};
	process.on("message", (message: unknown) => {
		if ((message as { type?: string } | null)?.type === "lavamusic_shutdown") {
			void shutdown("manager shutdown");
		}
	});
	process.on("SIGTERM", () => void shutdown("SIGTERM"));
	process.on("SIGINT", () => void shutdown("SIGINT"));
}

export async function launch() {
	const clientOptions: ClientOptions = {
		intents: [Guilds, GuildMessages, MessageContent, GuildVoiceStates],
		allowedMentions: { parse: ["users", "roles"], repliedUser: false },
		makeCache: Options.cacheWithLimits({
			...Options.DefaultMakeCacheSettings,
			MessageManager: 0,
			ThreadManager: 0,
			ThreadMemberManager: 0,
			GuildMemberManager: { maxSize: 10, keepOverLimit: (m) => m.id === m.client.user.id },
			UserManager: { maxSize: 10, keepOverLimit: (u) => u.id === u.client.user.id },
			GuildEmojiManager: 0,
			GuildStickerManager: 0,
			GuildBanManager: 0,
			GuildInviteManager: 0,
			GuildScheduledEventManager: 0,
			ReactionManager: 0,
			PresenceManager: 0,
			StageInstanceManager: 0,
			AutoModerationRuleManager: 0,
			DMMessageManager: 0,
		}),
		sweepers: {
			...Options.DefaultSweeperSettings,
			messages: {
				interval: 3600,
				filter: Sweepers.outdatedMessageSweepFilter(1800),
			},
			threads: {
				interval: 3600,
				filter: Sweepers.archivedThreadSweepFilter(1800),
			},
			invites: {
				interval: 3600,
				filter: Sweepers.expiredInviteSweepFilter(),
			},
		},
	};

	const client = new Lavamusic(clientOptions);
	registerShutdown(client);
	setupAntiCrash(client);
	await client.start(env.TOKEN);
}

// Allow standalone execution in dev mode (when this file is the entry point)
if (import.meta.main) launch();
