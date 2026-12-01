/**
 * 881903 (商業電台) live-stream resolver.
 *
 * The site exposes a per-request signed HLS URL. Getting it requires:
 *   1. GET https://www.881903.com/live/<ch>   -> window.vm.$initData holds two
 *      base64 fragments; atob(v1 + v2) is the "playlist.js" URL.
 *   2. GET playlist.js (single-use)           -> eval(atob("<chunks>")) defines a
 *      function that calls a custom base64 variant, window.atob2.
 *   3. Run that return-chain with the real atob/atob2 to get the edge-ts m3u8.
 *
 * window.atob2 lives in the site's own webpack chunk. Rather than fetch a
 * hash-named bundle at runtime, the (stable) module body is vendored below and
 * evaluated in an isolated function scope — no globals are touched.
 */
const AT80 = Buffer.from(
	"ci5kKHQse1Q6ZnVuY3Rpb24oKXtyZXR1cm4gaX0saTpmdW5jdGlvbigpe3JldHVybiBufX0pO3ZhciBuPWZ1bmN0aW9uKCl7KGZ1" +
		"bmN0aW9uKCl7dmFyIGU9WyJ3N2M5THNPcGZnPT0iLCJ3cHJDaFdZUHc1ST0iLCJPWGhNVWc9PSIsInc3bkRrbW9lZnc9PSIsIndv" +
		"ckNxTUs3WW40PSIsInc1QmpCOEsxdzR3PSIsImI4T2d3NnpEbDhPdyIsInc1TER1TU9JRlJFPSIsIkQ4S3ZhRWgwIiwiT2x6RHUy" +
		"TUciLCJ3N3BXYVNmRGp3PT0iLCJGQlBEZ2NLTVhRPT0iLCJOaGJEaHNLUWF3PT0iLCJiTUtUdzR3cndwYkRxUT09Iiwid3FneHdw" +
		"TENtTU8vUWxiQ3RjT0d3cUxDaUE9PSIsIk44T1FCY0tRWVZERHQxNDB3N2xrZU1LZ2I4S2tmMFRDcHpuQ3BzS3J3NnZEZ1hMQ3Ax" +
		"dGxNblBEbkZzSiIsIkRNS0RhOEtCdzdiQ3RjTzh3NXRZRHNPWkNzT3Z3b3ZDakZRUkhYL0NvaFVOIiwiUjFoUGVGbz0iLCJjY0sy" +
		"d3E5bkhnPT0iLCJ3NUY5Rk1PWndvST0iLCJ3cVRDZ2NLZVpXVT0iLCJKUkZHQmpERG95UT0iLCJjY0s5dzVuQ3FjT3ciLCJKQnZE" +
		"bk1PSmVRPT0iLCJHQ1hDazBBaXc3ZkRoblhDdUF2RGh3dz0iLCJ3b2hUYWNPR3c3M0RqOE84d3JZbSIsIk9uMVRVOEtrIiwidzYw" +
		"UndvWW1jOE8rIiwiSU1LYUJNT0diZz09IiwidzRkYWVRRERwZz09IiwiYVZiRGlzT2N3NWc9IiwiSUJCeEVRWT0iLCJ3cWNZdzZ2" +
		"RHQxOD0iLCJjOEtJZHNPbE1nPT0iLCJ3NHZEb3NPc055Zz0iLCJ3b1REZ01PVnc3WERsUT09IiwidzVZZHdyaEx3NlE9IiwiYmNP" +
		"SndwdkRpOE9iIiwidzZzWUpzT3JURmdvdzc5VXdva2ZVbWc9IiwiUGpKWEFnWT0iLCJSc0tFWmNLZHdyZz0iLCJEc09MTk1LR3c0" +
		"RT0iXTsoZnVuY3Rpb24oZSx0KXt2YXIgcj1mdW5jdGlvbih0KXt3aGlsZSgtLXQpZS5wdXNoKGUuc2hpZnQoKSl9O3IoKyt0KX0p" +
		"KGUsMzEwKTt2YXIgdD1mdW5jdGlvbiB0KHIsbil7ci09MDt2YXIgaT1lW3JdO2lmKHZvaWQgMD09PXQuZE5hSUluKXsoZnVuY3Rp" +
		"b24oKXt2YXIgZTt0cnl7dmFyIHQ9RnVuY3Rpb24oJ3JldHVybiAoZnVuY3Rpb24oKSB7fS5jb25zdHJ1Y3RvcigicmV0dXJuIHRo" +
		"aXMiKSggKSk7Jyk7ZT10KCl9Y2F0Y2gobil7ZT13aW5kb3d9dmFyIHI9IkFCQ0RFRkdISUpLTE1OT1BRUlNUVVZXWFlaYWJjZGVm" +
		"Z2hpamtsbW5vcHFyc3R1dnd4eXowMTIzNDU2Nzg5Ky89IjtlLmF0b2J8fChlLmF0b2I9ZnVuY3Rpb24oZSl7Zm9yKHZhciB0LG4s" +
		"aT1TdHJpbmcoZSkucmVwbGFjZSgvPSskLywiIiksbz0wLGE9MCxzPSIiO249aS5jaGFyQXQoYSsrKTt+biYmKHQ9byU0PzY0KnQr" +
		"bjpuLG8rKyU0KT9zKz1TdHJpbmcuZnJvbUNoYXJDb2RlKDI1NSZ0Pj4oLTIqbyY2KSk6MCluPXIuaW5kZXhPZihuKTtyZXR1cm4g" +
		"c30pfSkoKTt2YXIgbz1mdW5jdGlvbihlLHQpe3ZhciByLG49W10saT0wLG89IiIsYT0iIjtlPWF0b2IoZSk7Zm9yKHZhciBzPTAs" +
		"bD1lLmxlbmd0aDtzPGw7cysrKWErPSIlIi5jb25jYXQoIjAwIi5jb25jYXQoZS5jaGFyQ29kZUF0KHMpLnRvU3RyaW5nKDE2KSku" +
		"c2xpY2UoLTIpKTtlPWRlY29kZVVSSUNvbXBvbmVudChhKTtmb3IodmFyIGM9MDtjPDI1NjtjKyspbltjXT1jO2ZvcihjPTA7Yzwy" +
		"NTY7YysrKWk9KGkrbltjXSt0LmNoYXJDb2RlQXQoYyV0Lmxlbmd0aCkpJTI1NixyPW5bY10sbltjXT1uW2ldLG5baV09cjtjPTAs" +
		"aT0wO2Zvcih2YXIgdT0wO3U8ZS5sZW5ndGg7dSsrKWM9KGMrMSklMjU2LGk9KGkrbltjXSklMjU2LHI9bltjXSxuW2NdPW5baV0s" +
		"bltpXT1yLG8rPVN0cmluZy5mcm9tQ2hhckNvZGUoZS5jaGFyQ29kZUF0KHUpXm5bKG5bY10rbltpXSklMjU2XSk7cmV0dXJuIG99" +
		"O3QuYWN5bXprPW8sdC5qTm5Ja0U9e30sdC5kTmFJSW49ITB9dmFyIGE9dC5qTm5Ja0Vbcl07cmV0dXJuIHZvaWQgMD09PWE/KHZv" +
		"aWQgMD09PXQuSm1pQWpjJiYodC5KbWlBamM9ITApLGk9dC5hY3ltemsoaSxuKSx0LmpObklrRVtyXT1pKTppPWEsaX07d2luZG93" +
		"LmF0b2IyPWZ1bmN0aW9uKGUpe3ZhciByPXt3eXBqQzp0KCIweDAiLCJaKklYIiksbVJOY046ZnVuY3Rpb24oZSx0KXtyZXR1cm4g" +
		"ZTx0fSxWQ2hRcDpmdW5jdGlvbihlLHQpe3JldHVybiBlfHR9LGJlRE15OmZ1bmN0aW9uKGUsdCl7cmV0dXJuIGU8PHR9LE5QWFFy" +
		"OmZ1bmN0aW9uKGUsdCl7cmV0dXJuIGU+PXR9LG9Ld2pDOmZ1bmN0aW9uKGUsdCl7cmV0dXJuIGUmdH0sTERKcmQ6ZnVuY3Rpb24o" +
		"ZSx0KXtyZXR1cm4gZT4+PnR9LE5Dc2dhOmZ1bmN0aW9uKGUsdCl7cmV0dXJuIGUodCl9LHhqTVZrOmZ1bmN0aW9uKGUsdCl7cmV0" +
		"dXJuIGU8PXR9LEhlV0lFOmZ1bmN0aW9uKGUsdCl7cmV0dXJuIGV8dH0sbG5FSU06ZnVuY3Rpb24oZSx0KXtyZXR1cm4gZTw8dH0s" +
		"YmdoR0s6ZnVuY3Rpb24oZSx0KXtyZXR1cm4gZSZ0fSxxVGNScjpmdW5jdGlvbihlLHQpe3JldHVybiBlfHR9LE1WTFFoOmZ1bmN0" +
		"aW9uKGUsdCl7cmV0dXJuIGV8dH0sVENVS0Q6ZnVuY3Rpb24oZSx0KXtyZXR1cm4gZXx0fSxVQldXYjpmdW5jdGlvbihlLHQpe3Jl" +
		"dHVybiBlKHQpfSx2RlJXcjpmdW5jdGlvbihlLHQpe3JldHVybiBlKnR9fSxuPXJbdCgiMHgxIiwiNSNdNSIpXVt0KCIweDIiLCJV" +
		"QkdCIildKCJ8IiksaT0wO3doaWxlKDEpe3N3aXRjaChuW2krK10pe2Nhc2UiMCI6dmFyIG89MDtjb250aW51ZTtjYXNlIjEiOmZv" +
		"cih2YXIgYT0wO3JbdCgiMHgzIiwiKl0qQiIpXShhLHUpO2ErKylkPXJbdCgiMHg0IiwicVRhdSIpXShyLmJlRE15KGQsNSksbVt0" +
		"KCIweDUiLCJFSlZjIildKGVbYV0pKSxvKz01LHIuTlBYUXIobyw4KSYmKGNbZisrXT1yW3QoIjB4NiIsIlhIRyQiKV0oci5MREpy" +
		"ZChkLG8tOCksMjU1KSxvLT04KTtjb250aW51ZTtjYXNlIjIiOnJldHVybiByW3QoIjB4NyIsIm9OeW0iKV0ocyxjKTtjYXNlIjMi" +
		"OnZhciBzPWZ1bmN0aW9uKCl7dmFyIGU9bmV3IEFycmF5KDEyOCkscj1TdHJpbmcuZnJvbUNvZGVQb2ludHx8U3RyaW5nW3QoIjB4" +
		"OCIsIm5PRFEiKV0sbj1bXTtyZXR1cm4gZnVuY3Rpb24oaSl7dmFyIG89dCgiMHg5IiwiKl0qQiIpW3QoIjB4YSIsIndsdWYiKV0o" +
		"InwiKSxhPTA7d2hpbGUoMSl7c3dpdGNoKG9bYSsrXSl7Y2FzZSIwIjpyZXR1cm4gbi5qb2luKCIiKTtjYXNlIjEiOm5bdCgiMHhi" +
		"IiwiSiRhOSIpXT0wO2NvbnRpbnVlO2Nhc2UiMiI6Zm9yKHZhciBzPTA7bFt0KCIweGMiLCJFIyRZIildKHMsYyk7KWQ9aVtzKytd" +
		"LGwubG9Tck4oZCwxMjcpP3U9ZDpsLmxvU3JOKGQsMjIzKT91PWwuRmFDT0QobFt0KCIweGQiLCIlTShHIildKGxbdCgiMHhlIiwi" +
		"Z21AdCIpXShkLDMxKSw2KSw2MyZpW3MrK10pOmxbdCgiMHhmIiwiRUpWYyIpXShkLDIzOSk/dT1sW3QoIjB4MTAiLCJtbTZzIild" +
		"KGxbdCgiMHgxMSIsIjhPSlUiKV0obFt0KCIweDEyIiwiY0whYyIpXShsW3QoIjB4MTMiLCIqbk9pIildKGQsMTUpLDEyKSxsW3Qo" +
		"IjB4MTQiLCJPKE1nIildKDYzJmlbcysrXSw2KSksbFt0KCIweDE1IiwidTQqSCIpXShpW3MrK10sNjMpKTpTdHJpbmdbdCgiMHgx" +
		"NiIsIjViQSQiKV0/dT1sW3QoIjB4MTciLCJFSlZjIildKGxbdCgiMHgxOCIsIlBBcWEiKV0obC55Q3ZlVSg3JmQsMTgpLGxbdCgi" +
		"MHgxOSIsIlBxW2kiKV0obFt0KCIweDFhIiwiNWJBJCIpXShpW3MrK10sNjMpLDEyKSl8bFt0KCIweDFiIiwiaSFCUyIpXShsLnpX" +
		"Z29xKGlbcysrXSw2MyksNiksNjMmaVtzKytdKToodT02MyxzKz0zKSxuW3QoIjB4MWMiLCJ3bHVmIildKGVbdV18fChlW3VdPWwu" +
		"VlZjdnQocix1KSkpO2NvbnRpbnVlO2Nhc2UiMyI6dmFyIGM9aS5sZW5ndGg7Y29udGludWU7Y2FzZSI0Ijp2YXIgdSxkO2NvbnRp" +
		"bnVlfWJyZWFrfX19KCk7Y29udGludWU7Y2FzZSI0Ijp2YXIgbD17dWpLU3I6ZnVuY3Rpb24oZSxuKXtyZXR1cm4gclt0KCIweDFk" +
		"IiwibEF4SiIpXShlLG4pfSxsb1NyTjpmdW5jdGlvbihlLG4pe3JldHVybiByW3QoIjB4MWUiLCJxVGF1IildKGUsbil9LEZhQ09E" +
		"OmZ1bmN0aW9uKGUsbil7cmV0dXJuIHJbdCgiMHgxZiIsImFrd0oiKV0oZSxuKX0saE5HcEs6ZnVuY3Rpb24oZSxuKXtyZXR1cm4g" +
		"clt0KCIweDIwIiwiYjk2cSIpXShlLG4pfSxmT3VyTDpmdW5jdGlvbihlLHQpe3JldHVybiByLmJnaEdLKGUsdCl9LHRpQUZnOmZ1" +
		"bmN0aW9uKGUsbil7cmV0dXJuIHJbdCgiMHgyMSIsImNMIWMiKV0oZSxuKX0seldnb3E6ZnVuY3Rpb24oZSxuKXtyZXR1cm4gclt0" +
		"KCIweDIyIiwiaE5bKSIpXShlLG4pfSxyTXVhTjpmdW5jdGlvbihlLG4pe3JldHVybiByW3QoIjB4MjMiLCI0QjYxIildKGUsbil9" +
		"LHZjUlROOmZ1bmN0aW9uKGUsdCl7cmV0dXJuIHIuVENVS0QoZSx0KX0seUN2ZVU6ZnVuY3Rpb24oZSx0KXtyZXR1cm4gZTw8dH0s" +
		"dEd3cmc6ZnVuY3Rpb24oZSx0KXtyZXR1cm4gZTw8dH0sVlZjdnQ6ZnVuY3Rpb24oZSxuKXtyZXR1cm4gclt0KCIweDI0IiwiJU0o" +
		"RyIpXShlLG4pfX07Y29udGludWU7Y2FzZSI1Ijp2YXIgYz1uZXcgVWludDhBcnJheShyW3QoIjB4MjUiLCI2SkppIildKHJbdCgi" +
		"MHgyNiIsIjZKSmkiKV0odSw1KS84LDApKTtjb250aW51ZTtjYXNlIjYiOnZhciB1PWVbdCgiMHgyNyIsImwhNXIiKV07Y29udGlu" +
		"dWU7Y2FzZSI3IjplPWVbdCgiMHgyOCIsIkN6ZV4iKV0oKS5yZXBsYWNlKC9PL2csIjAiKS5yZXBsYWNlKC9bSUxdL2csIjEiKTtj" +
		"b250aW51ZTtjYXNlIjgiOnZhciBkPTA7Y29udGludWU7Y2FzZSI5Ijp2YXIgZj0wO2NvbnRpbnVlO2Nhc2UiMTAiOnZhciBtPXQo" +
		"IjB4MjkiLCI4T0pVIik7Y29udGludWV9YnJlYWt9fX0pKCl9LGk9ZnVuY3Rpb24oZSl7dmFyIHQ9L1w/cj1bXiZdKy8uZXhlYyhl" +
		"KTtyZXR1cm4gbnVsbCE9dCYmdC5sZW5ndGg+MD90WzBdLnN1YnN0cigzKTpudWxsfQ==",
	"base64",
);

const UA =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CHANNELS = {
	"881": "881",
	"903": "903",
	"864": "864",
} as const;

export type CrChannel = keyof typeof CHANNELS;

interface Atob2Window {
	atob: (input: string) => string;
	atob2?: (input: string) => string;
}

let atob2: ((input: string) => string) | null = null;

function loadAtob2(): (input: string) => string {
	if (atob2) return atob2;
	const win: Atob2Window = {
		atob: (input: string) => Buffer.from(input, "base64").toString("binary"),
	};
	const exportsObj: Record<string, unknown> = {};
	const req = ((_name: string) => ({})) as unknown as Record<string, unknown> &
		((name: string) => unknown);
	req.d = (exp: Record<string, unknown>, defs: Record<string, () => unknown>) => {
		for (const key of Object.keys(defs)) {
			Object.defineProperty(exp, key, { get: defs[key], enumerable: true });
		}
	};
	req.n = (mod: { __esModule?: boolean; default?: unknown }) => {
		const getter = mod && mod.__esModule ? () => mod.default : () => mod;
		(getter as unknown as { n: unknown }).n = mod;
		return getter;
	};
	req.o = (obj: object, prop: string) => Object.hasOwn(obj, prop);
	req.r = (exp: object) => {
		Object.defineProperty(exp, "__esModule", { value: true });
	};
	const moduleBody = AT80.toString("utf8");
	const factory = new Function("e", "t", "r", "window", "self", "document", moduleBody);
	factory({ exports: exportsObj }, exportsObj, req, win, {}, {});
	const init = exportsObj.i as (() => void) | undefined;
	if (typeof init === "function") init();
	if (typeof win.atob2 !== "function") throw new Error("881903 decoder failed to initialise");
	atob2 = win.atob2;
	return atob2;
}

const unescapeJs = (input: string): string =>
	input.replace(/\\x([0-9a-fA-F]{2})|\\u([0-9a-fA-F]{4})|\\(.)/g, (_, hex2, hex4, chr) => {
		if (hex2) return String.fromCharCode(Number.parseInt(hex2, 16));
		if (hex4) return String.fromCharCode(Number.parseInt(hex4, 16));
		return chr ?? "";
	});

const cache = new Map<string, { url: string; at: number }>();
const CACHE_TTL_MS = 60_000;

/** Resolve a playable HLS master playlist URL for a Commercial Radio channel. */
export async function resolve881(channel: CrChannel): Promise<string> {
	const cached = cache.get(channel);
	if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.url;

	const pageRes = await fetch(`https://www.881903.com/live/${CHANNELS[channel]}`, {
		headers: { "User-Agent": UA },
		signal: AbortSignal.timeout(15_000),
	});
	const html = await pageRes.text();
	const keys = html.match(
		/retrievePlaybackLink\(\) \{\s*var d = window\.vm\.\$initData;\s*return atob\(d\.([A-Za-z0-9]+) \+ d\.([A-Za-z0-9]+)\);/,
	);
	if (!keys) throw new Error("881903: playback keys not found (site changed?)");
	const grab = (key: string): string => {
		const found = html.match(new RegExp(`"${key}":"([^"]+)"`));
		if (!found) throw new Error(`881903: missing init data ${key}`);
		return found[1];
	};
	const playlistUrl = Buffer.from(grab(keys[1]) + grab(keys[2]), "base64").toString("utf8");

	const jsRes = await fetch(playlistUrl, {
		headers: { "User-Agent": UA, Referer: `https://www.881903.com/live/${channel}` },
		signal: AbortSignal.timeout(15_000),
	});
	const src = await jsRes.text();
	const outer = src.match(/eval\(atob\(([\s\S]*?)\)\);?\s*$/);
	if (!outer) throw new Error("881903: playlist.js payload not found (token already used?)");
	const chunks = [...outer[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => unescapeJs(m[1]));
	const decoded = Buffer.from(chunks.join(""), "base64").toString("utf8");
	const chain = decoded.match(/return\s+([\s\S]+?);?\s*\}$/);
	if (!chain) throw new Error("881903: decode chain not found");
	const atob = (input: string) => Buffer.from(input, "base64").toString("binary");
	const build = new Function("atob", "atob2", `return ${chain[1].trim()}`);
	const url = String(build(atob, loadAtob2()));
	if (!/^https:\/\//.test(url)) throw new Error("881903: resolver returned a non-URL");
	cache.set(channel, { url, at: Date.now() });
	return url;
}
