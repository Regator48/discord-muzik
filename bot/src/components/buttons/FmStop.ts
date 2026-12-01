import { type ButtonInteraction, EmbedBuilder } from "discord.js";
import { Component, type Lavamusic } from "../../structures";
import { HK_STATIONS, stationLabel, stopRadio } from "../../utils/HkRadio";

/**
 * "Stop radio" button on `#fm` picker/LIVE cards. customId: fm:stop:<guildId>:<userId>
 * Registered under the prefix "fm:stop" so InteractionCreate's startsWith()
 * fallback routes it here. Must exist as a global component — collector-only
 * buttons get "❌ Button handler not found" from the fallback path.
 */
export default class FmStop extends Component {
	constructor(client: Lavamusic) {
		super(client, { name: "fm:stop" });
	}

	public async run(interaction: ButtonInteraction): Promise<any> {
		const guildId = interaction.customId.split(":")[2] ?? interaction.guildId!;
		const player = this.client.manager.getPlayer(guildId);
		const active = player?.get<{ key: string }>("fm");

		// Nothing tuned → act as "cancel" on the picker (replaces the old "reply 0").
		let description = "📴 Cancelled — no station tuned in.";
		if (active && player) {
			const station = HK_STATIONS.find((s) => s.key === active.key);
			try {
				await stopRadio(player);
				description = `📴 ${
					station ? `**${stationLabel(station)}**` : "The radio"
				} stopped. Still in the voice channel — \`#leave\` to disconnect.`;
			} catch {
				description = "⚠️ Could not stop the radio — is it still playing?";
			}
		}

		// update() edits the message the button lives on; edits never re-notify.
		return await interaction
			.update({
				content: "",
				embeds: [new EmbedBuilder().setColor(this.client.color.main).setDescription(description)],
				components: [],
			})
			.catch(() => {});
	}
}
