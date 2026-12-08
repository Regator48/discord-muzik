import { ShardEvents, ShardingManager } from "discord.js";
import { env } from "./env";
import logger from "./structures/Logger";

/**
 * Starts the Sharding Manager
 */
export async function start() {
	const shardPath = process.argv[1];

	const manager = new ShardingManager(shardPath, {
		respawn: true,
		token: env.TOKEN,
		totalShards: "auto",
		shardList: "auto",
		execArgv: ["--smol"],
	});

	// Forward SIGTERM to the shards: each shard disconnects its voice players
	// before exiting (an abrupt kill orphans the voice session and Discord then
	// recycles its dead token -> 4006 on every later join).
	for (const signal of ["SIGTERM", "SIGINT"] as const) {
		process.on(signal, () => {
			logger.warn(`[MANAGER] ${signal} received — asking shards to leave voice`);
			try {
				for (const shard of manager.shards.values()) {
					shard.send({ type: "lavamusic_shutdown" }).catch(() => {});
				}
			} catch {}
			setTimeout(() => process.exit(0), 1200);
		});
	}

	manager.on("shardCreate", (shard) => {
		logger.info(`[MANAGER] Launching Shard ${shard.id}...`);

		shard.on(ShardEvents.Ready, () => {
			logger.start(`[MANAGER] Shard ${shard.id} connected to Discord's Gateway.`);
		});

		shard.on(ShardEvents.Death, () => {
			logger.error(`[MANAGER] Shard ${shard.id} died unexpectedly.`);
		});

		shard.on(ShardEvents.Error, (err) => {
			logger.error(`[MANAGER] Shard ${shard.id} error:`, err);
		});
	});

	try {
		// Disable timeout to allow heavy DB initialization (prevent ShardingReadyDied)
		await manager.spawn({ timeout: -1 });
		const totalShards = manager.shards.size;
		logger.start(
			`[MANAGER] ${totalShards} shard${totalShards > 1 ? "s" : ""} spawned successfully.`,
		);
	} catch (error) {
		logger.error("[MANAGER] Failed to spawn shards:", error);
	}
}
