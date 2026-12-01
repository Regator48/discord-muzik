import { Events } from "discord.js";
import { AutoPoster } from "topgg-autoposter";
import { env } from "../../env";
import { Event, type Lavamusic } from "../../structures/index";
import logger from "../../structures/Logger";
import { LavamusicEventType } from "../../types/events";
import { HK_STATIONS, LX_PROXY_URL } from "../../utils/HkRadio";

/** GET with a hard timeout; returns "up (HTTP n)" or "DOWN (reason)". */
async function probe(url: string, timeoutMs = 2000): Promise<string> {
	try {
		const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
		// Any HTTP status proves reachability (lavalink /version 401s without auth).
		return `up (HTTP ${res.status})`;
	} catch (error) {
		return `DOWN (${error instanceof Error ? error.name : "error"})`;
	}
}

export default class Ready extends Event {
	constructor(client: Lavamusic, file: string) {
		super(client, file, {
			type: LavamusicEventType.Client,
			name: Events.ClientReady,
		});
	}

	public async run(): Promise<void> {
		logger.success(`${this.client.user?.tag} is ready!`);

		// Pre-flight: surface a dead lx-proxy/lavalink in logs immediately after
		// boot, instead of the first #fm tune being the hint minutes later.
		const groups = HK_STATIONS.reduce<Record<string, number>>((acc, s) => {
			acc[s.group] = (acc[s.group] ?? 0) + 1;
			return acc;
		}, {});
		const node = env.NODES[0];
		const [proxy, lavalink] = await Promise.all([
			probe(`${LX_PROXY_URL}/health`),
			probe(
				`${node?.secure ? "https" : "http"}://${node?.host ?? "127.0.0.1"}:${node?.port ?? 2333}/version`,
			),
		]);
		const groupSummary = Object.entries(groups)
			.map(([g, n]) => `${g} ${n}`)
			.join(", ");
		const line = `[pre-flight] HK stations: ${HK_STATIONS.length} (${groupSummary}) | lx-proxy: ${proxy} | lavalink: ${lavalink}`;
		if (line.includes("DOWN")) logger.warn(line);
		else logger.info(line);

		this.client.user?.setPresence({
			activities: [
				{
					name: env.BOT_ACTIVITY,
					type: env.BOT_ACTIVITY_TYPE,
				},
			],
			status: env.BOT_STATUS as any,
		});

		if (env.TOPGG) {
			const autoPoster = AutoPoster(env.TOPGG, this.client);
			autoPoster.on("posted", (_stats) => {
				logger.info("Successfully posted stats to Top.gg!");
			});
		} else {
			logger.warn("Top.gg token not found. Skipping auto poster.");
		}
		await this.client.manager.init({ ...this.client.user!, shards: "auto" });
	}
}
