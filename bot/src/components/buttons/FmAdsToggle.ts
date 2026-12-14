/**
 * "Ad music: on/off" button on the fm picker/LIVE cards.
 * customId: fm:ads:<guildId>:<userId> — toggles the TVB ad-break replacement
 * (duck + playlist) on the relay, and updates its own label.
 */
import { ActionRowBuilder, ButtonBuilder, type ButtonInteraction, ButtonStyle } from "discord.js";
import { Component, type Lavamusic } from "../../structures";
import { adList, adToggle } from "../../utils/AdPlaylist";

export default class FmAdsToggle extends Component {
	constructor(client: Lavamusic) {
		super(client, { name: "fm:ads" });
	}

	public async run(interaction: ButtonInteraction): Promise<any> {
		const current = (await adList())?.enabled ?? true;
		const next = !current;
		const res = await adToggle(next);
		if (!res) {
			return await interaction
				.reply({ content: "⚠️ The relay didn't respond — try again.", flags: 64 })
				.catch(() => {});
		}

		// Update every row of this message, but only the fm:ads button.
		const rows = (interaction.message.components as unknown[]).map((row) => {
			const components = (row as { components?: Record<string, unknown>[] }).components ?? [];
			const rebuilt = new ActionRowBuilder<ButtonBuilder>();
			for (const component of components) {
				const button = ButtonBuilder.from(component as never);
				if (String(component.custom_id ?? "").startsWith("fm:ads:")) {
					button
						.setLabel(`Ad music: ${next ? "on" : "off"}`)
						.setStyle(next ? ButtonStyle.Success : ButtonStyle.Secondary);
				}
				rebuilt.addComponents(button);
			}
			return rebuilt;
		});

		return await interaction
			.update({
				components: rows,
			})
			.catch(() => {});
	}
}
