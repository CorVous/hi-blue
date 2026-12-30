import { upstreamMessageOf } from "../llm-client.js";

export const SPINNING_UP_NEW_ROOM = "spinning up a new room…";

export function newRoomFailedText(detail: string): string {
	return `could not spin up a new room: ${detail}`;
}

export function withUpstreamMessage(text: string, err: unknown): string {
	const upstreamMessage = upstreamMessageOf(err);
	return upstreamMessage === null ? text : `${text} (${upstreamMessage})`;
}
