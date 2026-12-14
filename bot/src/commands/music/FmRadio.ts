import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	EmbedBuilder,
	type GuildMember,
	MessageFlags,
	StringSelectMenuBuilder,
	type VoiceChannel,
} from "discord.js";
import { Command, type Context, type Lavamusic } from "../../structures/index";
import logger from "../../structures/Logger";
import { adAdd, adClear, adDuckRatio, adList, adRemove, adToggle } from "../../utils/AdPlaylist";
import {
	findStation,
	GROUP_EMOJI,
	HK_STATIONS,
	type HkGroup,
	type HkStation,
	stationLabel,
	stopRadio,
	tuneStation,
} from "../../utils/HkRadio";
import { formatNowPlaying, getNowPlaying } from "../../utils/HkRadioNow";
import {
	Connect,
	EmbedLinks,
	ReadMessageHistory,
	SendMessages,
	Speak,
	ViewChannel,
} from "../../utils/Permissions";
import { type ProxyEntry, proxyFetch, proxyResolve } from "../../utils/ProxyStream";
import { testDuck } from "../../utils/TvbAdNotice";
import { coldVoiceJoin } from "../../utils/VoiceStateCache";

const PICK_TIMEOUT_MS = 60_000;

/** Unique per guild+invoker so two `r!fm` pickers in one guild can't cross-wire. */
const fmPickId = (guildId: string, userId: string): string => `fm:pick:${guildId}:${userId}`;
const fmStopId = (guildId: string, userId: string): string => `fm:stop:${guildId}:${userId}`;
const fmAdsId = (guildId: string, userId: string): string => `fm:ads:${guildId}:${userId}`;

const GROUP_TITLE: Record<HkGroup, string> = {
	RTHK: "📻 香港電台 RTHK",
	"881903": "🎙️ 商業電台 881903",
	Metro: "📡 新城廣播 Metro Radio",
	TVB: "📺 無綫電視 TVB（聲音直播）",
};

export default class FmRadio extends Command {
	constructor(client: Lavamusic) {
		super(client, {
			name: "fm",
			description: {
				content:
					"Listen to live Hong Kong radio & TV news audio (RTHK · 881903 · Metro · TVB) in your voice channel",
				usage: "fm [station | status | stop | ads list|add|remove|clear|on|off|volume]",
				examples: [
					"fm",
					"fm 3",
					"fm 903",
					"fm rthk1",
					"fm stop",
					"fm status",
					"fm ads list",
					"fm ads add <youtube link or search>",
					"fm ads remove 2",
					"fm ads volume 20",
					"fm ads off",
				],
			},
			category: "music",
			aliases: ["hkfm"],
			cooldown: 5,
			args: false,
			vote: false,
			player: {
				voice: true,
				dj: false,
				active: false,
				djPerm: null,
			},
			permissions: {
				dev: false,
				client: [SendMessages, ReadMessageHistory, ViewChannel, EmbedLinks, Connect, Speak],
				user: [],
			},
			slashCommand: true,
			options: [
				{
					name: "station",
					description: "Station number/name, or stop/status",
					type: 3,
					required: false,
					choices: [
						...HK_STATIONS.map((station, index) => ({
							name: `${index + 1}. ${station.nameEn} · ${station.name}`,
							value: station.key,
						})),
						{ name: "Stop the radio", value: "stop" },
						{ name: "Show what's on air", value: "status" },
					],
				},
			],
		});
	}

	private listEmbed(client: Lavamusic, activeKey?: string): any {
		const lines: string[] = [];
		let group: HkGroup | null = null;

		HK_STATIONS.forEach((station, index) => {
			if (station.group !== group) {
				group = station.group;
				if (lines.length > 0) lines.push("");
				lines.push(`**${GROUP_TITLE[group]}**`);
			}
			const marker = station.key === activeKey ? " ▶" : "";
			lines.push(
				`${index + 1}. ${GROUP_EMOJI[station.group]} ${station.nameEn} · ${station.name} — ${station.desc}${marker}`,
			);
		});

		lines.push("");
		lines.push(`-# Pick a station from the menu below · \`r!fm stop\` ends the radio.`);

		return client
			.embed()
			.setColor(client.color.main)
			.setTitle("香港電台 · 商業電台 · 新城 · 無綫新聞 — HK Live Radio")
			.setDescription(lines.join("\n"));
	}
	/** Select menu (16 options < 25 limit) + Stop button for the picker message. */
	private pickerComponents(guildId: string, userId: string, disabled = false) {
		const select = new StringSelectMenuBuilder()
			.setCustomId(fmPickId(guildId, userId))
			.setPlaceholder("🎧 Pick a station…")
			.addOptions(
				HK_STATIONS.map((station) => ({
					label: `${station.nameEn} · ${station.name}`.slice(0, 100),
					description: `${station.group} · ${station.desc}`.slice(0, 100),
					value: station.key,
				})),
			)
			.setDisabled(disabled);

		const stop = new ButtonBuilder()
			.setCustomId(fmStopId(guildId, userId))
			.setLabel("Stop radio")
			.setEmoji("⏹️")
			.setStyle(ButtonStyle.Danger)
			.setDisabled(disabled);

		const ads = new ButtonBuilder()
			.setCustomId(fmAdsId(guildId, userId))
			.setLabel("Ad music: on")
			.setEmoji("🔊")
			.setStyle(ButtonStyle.Secondary)
			.setDisabled(disabled);

		return [
			new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select),
			new ActionRowBuilder<ButtonBuilder>().addComponents(stop, ads),
		];
	}

	/** Stop-only row for the LIVE card (no select menu once tuned in). */
	private stopRow(guildId: string, userId: string) {
		return [
			new ActionRowBuilder<ButtonBuilder>().addComponents(
				new ButtonBuilder()
					.setCustomId(fmStopId(guildId, userId))
					.setLabel("Stop radio")
					.setEmoji("⏹️")
					.setStyle(ButtonStyle.Danger),
				new ButtonBuilder()
					.setCustomId(fmAdsId(guildId, userId))
					.setLabel("Ad music: on")
					.setEmoji("🔊")
					.setStyle(ButtonStyle.Secondary),
			),
		];
	}

	private async tune(
		client: Lavamusic,
		ctx: Context,
		station: HkStation,
		respond: (payload: any) => Promise<any> = (payload) => ctx.editMessage(payload),
	): Promise<any> {
		const memberVoiceChannel = (ctx.member as GuildMember | null)?.voice?.channel as
			| VoiceChannel
			| undefined;
		if (!memberVoiceChannel) {
			return await respond({
				content: "",
				embeds: [
					client
						.embed()
						.setColor(client.color.red)
						.setDescription("You need to be in a voice channel!"),
				],
			});
		}

		let player = client.manager.getPlayer(ctx.guild.id);
		if (!player) {
			player = client.manager.createPlayer({
				guildId: ctx.guild.id,
				voiceChannelId: memberVoiceChannel.id,
				textChannelId: ctx.channel.id,
				selfMute: false,
				selfDeaf: true,
				vcRegion: memberVoiceChannel.rtcRegion!,
			});
		}
		// Discord won't re-send VOICE_SERVER_UPDATE for a re-join to a channel the
		// bot already holds a voice session in — so when we hold a session that is
		// not actually live, drop it first and let the join below negotiate a
		// FRESH token. A healthy connection is left untouched (no extra joins).
		// Follow the invoker: an existing player may be parked in another channel
		// (e.g. the 24/7 channel), and r!fm must play where the user actually is.
		let moved = false;
		if (player.voiceChannelId && player.voiceChannelId !== memberVoiceChannel.id) {
			logger.info(
				`[FM] moving player ${player.voiceChannelId} -> ${memberVoiceChannel.id} for ${ctx.guild.id}`,
			);
			await player.changeVoiceState({
				voiceChannelId: memberVoiceChannel.id,
				selfDeaf: true,
				selfMute: false,
			});
			moved = true;
		}
		// A move already minted a fresh voice session; leave+rejoin right after it
		// would invalidate that session (4006).
		if (!moved && !player.connected) {
			await coldVoiceJoin(client, ctx.guild.id);
			await player.connect();
		}
		logger.info(
			`[FM] ${station.key}: connect() done, connected=${player.connected}, vc=${player.voiceChannelId}`,
		);

		console.log(
			`[FM] tune() ${station.key} vc=${memberVoiceChannel.id} connected=${player.connected}`,
		);
		const result = await tuneStation(client, player, station, ctx.author);

		if (!result.ok) {
			return await ctx.editMessage({
				content: "",
				embeds: [
					client
						.embed()
						.setColor(client.color.red)
						.setDescription(
							`Could not tune in to **${stationLabel(station)}**.\n${result.error ?? ""}\n\n-# Try another station with \`r!fm\`.`,
						),
				],
			});
		}

		const footer =
			station.group === "881903"
				? "-# 881903 links are signed per session — if the stream drops, the bot re-tunes automatically."
				: "-# HLS live stream · the bot re-tunes if the stream drops.";

		const now = await getNowPlaying(station); // warmed here; TrackStart then hits the cache
		const embed = client
			.embed()
			.setColor(client.color.green)
			.setTitle(`${GROUP_EMOJI[station.group]} ${stationLabel(station)}`)
			.setDescription(
				`🔴 **LIVE** — ${station.desc}${formatNowPlaying(now)}\n\n\`r!fm stop\` or the button below ends the radio · \`r!fm\` for the station list\n${footer}`,
			);
		if (now?.art) embed.setThumbnail(now.art);
		const sent = await respond({
			content: "",
			embeds: [embed],
			components: this.stopRow(ctx.guild.id, ctx.author?.id ?? ""),
		});
		// Remember the card so the ad-break notice can edit it instead of
		// posting a new message on every switch.
		const sentId = (sent as { id?: string })?.id;
		if (sentId) {
			player.set("fmCard", {
				channelId:
					(sent as { channelId?: string })?.channelId ??
					(sent as { channel_id?: string })?.channel_id ??
					ctx.channel.id,
				messageId: sentId,
				description: embed.data.description ?? "",
			});
		}
		return sent;
	}

	private async handleAds(client: Lavamusic, ctx: Context, query: string): Promise<any> {
		const rest = query.replace(/^ads?\s*/i, "").trim();
		const [subRaw, ...tail] = rest.split(/\s+/);
		const sub = (subRaw || "list").toLowerCase();
		const arg = tail.join(" ").trim();
		const embed = () => client.embed().setColor(client.color.main);

		const list = async () => (await adList()) ?? { source: "folder" as const, items: [] };

		if (["off", "disable", "passthrough", "原聲"].includes(sub)) {
			const res = await adToggle(false);
			return await ctx.sendMessage({
				embeds: [
					embed().setDescription(
						res && res.enabled === false
							? "📴 Ad replacement **off** — TVB ads will play as-is. `r!fm ads on` to bring the music back."
							: "Could not change the ad mode.",
					),
				],
			});
		}

		if (["on", "enable"].includes(sub)) {
			const res = await adToggle(true);
			return await ctx.sendMessage({
				embeds: [
					embed().setDescription(
						res && res.enabled === true
							? "📺 Ad replacement **on** — music will play over the ad breaks again."
							: "Could not change the ad mode.",
					),
				],
			});
		}

		if (["test", "demo"].includes(sub)) {
			const player = client.manager.getPlayer(ctx.guild.id);
			if (!player?.voiceChannelId) {
				return await ctx.sendMessage({
					embeds: [embed().setDescription("Tune in first — `r!fm tvb`.")],
				});
			}
			const before = player.volume ?? 100;
			await testDuck(player, 15);
			return await ctx.sendMessage({
				embeds: [
					embed().setDescription(
						`🔉 Test duck: fading **${before}% → ${Math.round(before * (await (await fetch(`${process.env.LX_PROXY_URL}/health`)).json()).duck_ratio * 100)}%** for 15 s, then back up.`,
					),
				],
			});
		}

		if (["list", "show", "清單"].includes(sub)) {
			const data = await list();
			if (!data.items.length) {
				return await ctx.sendMessage({
					embeds: [
						embed().setDescription(
							`No songs in the ad-break playlist yet.\nAdd one with \`r!fm ads add <youtube link or search>\`.\n-# Source: ${data.source === "custom" ? "custom playlist" : "local ad-music folder"}`,
						),
					],
				});
			}
			const lines = data.items.map((it, i) => `**${i + 1}.** [${it.title}](${it.url})`).join("\n");
			return await ctx.sendMessage({
				embeds: [
					embed()
						.setTitle("🎵 Ad-break playlist")
						.setDescription(
							`${lines}\n\n-# \`r!fm ads add <song>\` · \`r!fm ads remove <n>\` · \`r!fm ads clear\``,
						),
				],
			});
		}

		if (["add", "加"].includes(sub)) {
			if (!arg) {
				return await ctx.sendMessage({
					embeds: [embed().setDescription("Usage: `r!fm ads add <youtube link or search text>`")],
				});
			}
			let url = arg;
			let title = arg;
			if (/open\.spotify\.com\//i.test(arg)) {
				// Spotify can't be streamed directly: scrape the embed to a
				// "title - artists" query, then take the first YouTube match.
				const sp = await proxyFetch<{ items?: { query?: string }[] }>("/spotify", {
					url: arg,
					limit: "1",
				});
				const q = sp?.items?.[0]?.query;
				if (!q) {
					return await ctx.sendMessage({
						embeds: [
							embed()
								.setColor(client.color.red)
								.setDescription("Couldn't read that Spotify link — try the song title instead."),
						],
					});
				}
				const found = await proxyFetch<{ items?: ProxyEntry[]; results?: ProxyEntry[] }>(
					"/search",
					{ q },
				);
				const first = found?.items?.[0] ?? found?.results?.[0];
				if (!first) {
					return await ctx.sendMessage({
						embeds: [
							embed()
								.setColor(client.color.red)
								.setDescription(`Found **${q}** on Spotify but no YouTube match.`),
						],
					});
				}
				url = first.pageUrl;
				title = first.title;
			} else if (/^https?:\/\//i.test(arg)) {
				const resolved = await proxyResolve(arg);
				if (resolved) {
					url = resolved.pageUrl;
					title = resolved.title;
				}
			} else {
				const found = await proxyFetch<{ items?: ProxyEntry[]; results?: ProxyEntry[] }>(
					"/search",
					{ q: arg },
				);
				const first = found?.items?.[0] ?? found?.results?.[0];
				if (!first) {
					return await ctx.sendMessage({
						embeds: [
							embed().setColor(client.color.red).setDescription(`Couldn't find **${arg}**.`),
						],
					});
				}
				url = first.pageUrl;
				title = first.title;
			}
			const res = await adAdd(url, title);
			if (!res) {
				return await ctx.sendMessage({
					embeds: [
						embed()
							.setColor(client.color.red)
							.setDescription("Ad playlist is unavailable right now."),
					],
				});
			}
			return await ctx.sendMessage({
				embeds: [
					embed().setDescription(
						res.duplicate
							? `**${title}** is already in the ad playlist.`
							: `➕ Added **${title}** — ${res.items.length} song(s) in the ad playlist.`,
					),
				],
			});
		}

		if (["remove", "rm", "del", "刪"].includes(sub)) {
			const n = Number.parseInt(arg, 10);
			if (!Number.isFinite(n)) {
				return await ctx.sendMessage({
					embeds: [
						embed().setDescription("Usage: `r!fm ads remove <number>` (see `r!fm ads list`)"),
					],
				});
			}
			const res = await adRemove(n);
			if (!res) {
				return await ctx.sendMessage({
					embeds: [
						embed()
							.setColor(client.color.red)
							.setDescription("Could not remove — check the number."),
					],
				});
			}
			return await ctx.sendMessage({
				embeds: [embed().setDescription(`➖ Removed #${n} — ${res.items.length} song(s) left.`)],
			});
		}

		if (["volume", "vol", "duck"].includes(sub)) {
			const n = Number.parseInt(arg, 10);
			if (!Number.isFinite(n) || n < 1 || n > 99) {
				return await ctx.sendMessage({
					embeds: [
						embed().setDescription(
							"Usage: `r!fm ads volume <1-99>` — volume during ad breaks, as a % of the normal volume.",
						),
					],
				});
			}
			const res = await adDuckRatio(n / 100);
			return await ctx.sendMessage({
				embeds: [
					embed().setDescription(
						res
							? `🔉 Ad-break volume set to **${n}%** of the normal level (fades down slowly when a break starts).`
							: "Could not set the ad volume.",
					),
				],
			});
		}

		if (["clear", "清空"].includes(sub)) {
			const res = await adClear();
			return await ctx.sendMessage({
				embeds: [
					embed().setDescription(
						res
							? "🧹 Ad playlist cleared — the local ad-music folder is used again."
							: "Could not clear the playlist.",
					),
				],
			});
		}

		return await ctx.sendMessage({
			embeds: [
				embed().setDescription(
					"`r!fm ads list` · `r!fm ads add <song>` · `r!fm ads remove <n>` · `r!fm ads clear`",
				),
			],
		});
	}

	public async run(client: Lavamusic, ctx: Context, args: string[]): Promise<any> {
		const query = args.join(" ").trim();
		const player = client.manager.getPlayer(ctx.guild.id);

		// r!fm ads [list|add <query>|remove <n>|clear] — the ad-break playlist.
		if (/^ads?\b/i.test(query)) {
			return await this.handleAds(client, ctx, query);
		}

		if (/^(stop|off|停|收檔)$/i.test(query)) {
			if (!player || !player.get("fm")) {
				return await ctx.sendMessage({
					embeds: [
						client
							.embed()
							.setColor(client.color.red)
							.setDescription("No radio station is tuned in. Run `r!fm` to see the list."),
					],
				});
			}
			await stopRadio(player);
			return await ctx.sendMessage({
				embeds: [
					client
						.embed()
						.setColor(client.color.main)
						.setDescription(
							"📴 Radio stopped. Still in the voice channel — `#leave` to disconnect.",
						),
				],
			});
		}

		if (/^(status|now|nowplaying|現況)$/i.test(query)) {
			const active = player?.get<{ key: string }>("fm");
			const station = active ? HK_STATIONS.find((s) => s.key === active.key) : undefined;
			if (!station) {
				return await ctx.sendMessage({
					embeds: [
						client
							.embed()
							.setColor(client.color.red)
							.setDescription("No radio station is tuned in. Run `r!fm` to see the list."),
					],
				});
			}
			const now = await getNowPlaying(station); // fail-soft, 5-min shared cache
			const embed = client
				.embed()
				.setColor(client.color.main)
				.setTitle(`${GROUP_EMOJI[station.group]} ${stationLabel(station)}`)
				.setDescription(`🔴 **LIVE** — ${station.desc}${formatNowPlaying(now)}`);
			if (now?.art) embed.setThumbnail(now.art);
			return await ctx.sendMessage({ embeds: [embed] });
		}

		if (query) {
			const station = findStation(query);
			if (!station) {
				return await ctx.sendMessage({
					embeds: [
						client
							.embed()
							.setColor(client.color.red)
							.setDescription(
								`No HK station matches **${query}**. Run \`r!fm\` for the list (or try \`r!fm 903\`, \`r!fm rthk3\`).`,
							),
					],
				});
			}
			await ctx.sendDeferMessage(`Tuning in to ${stationLabel(station)}...`);
			return await this.tune(client, ctx, station);
		}

		const activeKey = player?.get<{ key: string }>("fm")?.key;
		await ctx.sendMessage({
			embeds: [this.listEmbed(client, activeKey)],
			components: this.pickerComponents(ctx.guild.id, ctx.author?.id ?? ""),
		});

		// ctx.sendMessage() resolves to an InteractionResponse for slash (no
		// collector); grab the real Message — same shim as Search.ts.
		let sentMessage: any = ctx.msg;
		if (ctx.isInteraction && !sentMessage?.createMessageComponentCollector) {
			sentMessage = await ctx.interaction!.fetchReply();
		}

		const pickId = fmPickId(ctx.guild.id, ctx.author?.id ?? "");

		const collector = sentMessage.createMessageComponentCollector({
			filter: (i: any) => i.isStringSelectMenu() && i.customId === pickId,
			time: PICK_TIMEOUT_MS,
		});

		collector.on("collect", async (int: any) => {
			// Only the invoker tunes; everyone else gets a hint instead of a dead click.
			if (int.user.id !== ctx.author?.id) {
				return await int
					.reply({
						content: `This picker belongs to <@${ctx.author?.id}> — run \`r!fm\` for your own.`,
						flags: MessageFlags.Ephemeral | MessageFlags.SuppressNotifications,
					})
					.catch(() => {});
			}

			const station = HK_STATIONS.find((st) => st.key === int.values[0]);
			if (!station) {
				return await int
					.reply({
						content: "Unknown station — run `r!fm` again.",
						flags: MessageFlags.Ephemeral | MessageFlags.SuppressNotifications,
					})
					.catch(() => {});
			}

			// Stop accepting further picks *before* the async tune-in starts.
			collector.stop("picked");

			await int.update({
				content: "",
				embeds: [
					client
						.embed()
						.setColor(client.color.main)
						.setDescription(`Tuning in to **${stationLabel(station)}**…`),
				],
				components: [],
			});

			return await this.tune(client, ctx, station, (payload) => int.editReply(payload));
		});

		collector.on("end", async (_collected: any, reason: string) => {
			if (reason !== "time" && reason !== "idle") return;
			try {
				// The global fm:stop component may already have rewritten this message —
				// don't resurrect the picker over the "radio stopped" card.
				const fresh = await sentMessage.fetch().catch(() => null);
				if (!fresh || fresh.components.length === 0) return;

				const expired = EmbedBuilder.from(fresh.embeds[0]).setDescription(
					`${fresh.embeds[0]?.description ?? ""}\n-# ⌛ Picker expired — run \`r!fm\` again.`,
				);
				await ctx.editMessage({
					content: "",
					embeds: [expired],
					components: this.pickerComponents(ctx.guild.id, ctx.author?.id ?? "", true),
				});
			} catch {
				// message deleted / missing permissions — nothing to clean up
			}
		});
	}
}
