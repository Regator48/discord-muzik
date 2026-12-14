/** Client for the relay's Discord-managed ad-break playlist (/ad-playlist). */
const RELAY = process.env.LX_PROXY_URL ?? "http://lx-proxy:4568";

export interface AdItem {
	url: string;
	title: string;
}

export interface AdPlaylist {
	source: "custom" | "env" | "folder";
	items: AdItem[];
	enabled?: boolean;
	duck_ratio?: number;
	duplicate?: boolean;
}

async function call(
	path: string,
	init?: { method?: string; body?: unknown },
): Promise<AdPlaylist | null> {
	try {
		const res = await fetch(`${RELAY}${path}`, {
			method: init?.method ?? "GET",
			headers: init?.body ? { "Content-Type": "application/json" } : undefined,
			body: init?.body ? JSON.stringify(init.body) : undefined,
			signal: AbortSignal.timeout(8000),
		});
		if (!res.ok) return null;
		return (await res.json()) as AdPlaylist;
	} catch {
		return null;
	}
}

export const adList = () => call("/ad-playlist");
export const adAdd = (url: string, title?: string) =>
	call("/ad-playlist", { method: "POST", body: { op: "add", url, title } });
export const adRemove = (index: number) =>
	call("/ad-playlist", { method: "POST", body: { op: "remove", index } });
export const adClear = () => call("/ad-playlist", { method: "POST", body: { op: "clear" } });
export const adToggle = (enabled: boolean) =>
	call("/ad-playlist", { method: "POST", body: { op: enabled ? "enable" : "disable" } });
/** Duck level during ad breaks, as a fraction of the normal volume (0.05-0.95). */
export const adDuckRatio = (ratio: number) =>
	call("/ad-playlist", { method: "POST", body: { op: "duckratio", ratio } });
