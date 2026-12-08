import { Event, type Lavamusic } from "../../structures/index";
import logger from "../../structures/Logger";
import { LavamusicEventType } from "../../types/events";
import { cacheVoiceUpdate } from "../../utils/VoiceStateCache";

export default class Raw extends Event {
	client: Lavamusic;

	constructor(client: Lavamusic, file: string) {
		super(client, file, {
			type: LavamusicEventType.Client,
			name: "raw",
		});
		this.client = client;
	}

	public async run(d: any): Promise<void> {
		if (d?.t === "VOICE_SERVER_UPDATE" || d?.t === "VOICE_STATE_UPDATE") {
			cacheVoiceUpdate(d);
			logger.info(
				`[voice] gateway ${d.t} (guild ${d.d?.guild_id ?? "?"}, user ${d.d?.user_id ?? "-"}, state-ch ${d.d?.channel_id ?? "-"}, token ${d.d?.token ? "yes" : "no"}, sid ${String(d.d?.session_id ?? "-").slice(0, 10)})`,
			);
		}
		this.client.manager.sendRawData(d);
	}
}
