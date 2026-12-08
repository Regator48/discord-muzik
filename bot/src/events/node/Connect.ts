import type { LavalinkNode } from "lavalink-client";
import { Event, type Lavamusic } from "../../structures/index";
import logger from "../../structures/Logger";
import { LavamusicEventType } from "../../types/events";
import { LOG_LEVEL } from "../../types/log";
import { sendLog } from "../../utils/BotLog";
import { coldVoiceJoin, replayVoiceUpdate } from "../../utils/VoiceStateCache";
export default class Connect extends Event {
	constructor(client: Lavamusic, file: string) {
		super(client, file, {
			type: LavamusicEventType.Node,
			name: "connect",
		});
	}

	public async run(node: LavalinkNode): Promise<void> {
		logger.success(`Node ${node.id} is ready!`);

		// A Lavalink restart destroys the media session while the bot's player
		// still believes it is connected, so r!fm would skip the voice join and
		// Lavalink would never receive a voice update. Re-negotiate every player.
		setTimeout(() => {
			for (const player of this.client.manager.players.values()) {
				if (!player.voiceChannelId) continue;
				// Re-send the cached voice payload to Lavalink only: that re-opens
				// the media socket without touching a healthy gateway voice state
				// (a forced leave would kill a working connection).
				logger.warn(`[voice] node ready: replaying voice state for ${player.guildId}`);
				replayVoiceUpdate(this.client, player.guildId);
			}
		}, 2000);

		let data = await this.client.db.get_247();
		if (!data) return;

		if (!Array.isArray(data)) {
			data = [data];
		}

		data.forEach((main: { guildId: string; textId: string; voiceId: string }, index: number) => {
			setTimeout(async () => {
				const guild = this.client.guilds.cache.get(main.guildId);
				if (!guild) return;

				const channel = guild.channels.cache.get(main.textId);
				const vc = guild.channels.cache.get(main.voiceId);

				if (channel && vc) {
					try {
						const player = this.client.manager.createPlayer({
							guildId: guild.id,
							voiceChannelId: vc.id,
							textChannelId: channel.id,
							selfDeaf: true,
							selfMute: false,
						});
						if (!player.connected) {
							await coldVoiceJoin(this.client, guild.id);
							await player.connect();
						}
					} catch (error) {
						logger.error(`Failed to create queue for guild ${guild.id}: ${error}`);
					}
				} else {
					logger.warn(
						`Missing channels for guild ${guild.id}. Text channel: ${main.textId}, Voice channel: ${main.voiceId}`,
					);
				}
			}, index * 1000);
		});

		sendLog(this.client, `Node ${node.id} is ready!`, LOG_LEVEL.SUCCESS);
	}
}
