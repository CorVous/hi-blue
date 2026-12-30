export const ACTIVE_SESSION_KEY = "hi-blue:active-session";
export const SESSIONS_PREFIX = "hi-blue:sessions/";
export const ARCHIVE_PREFIX = "hi-blue:archive/";
export const OPENROUTER_KEY_STORAGE_KEY = "openrouter_key";

export function sessionDir(sessionId: string): string {
	return `${SESSIONS_PREFIX}${sessionId}/`;
}

export function sessionFileKey(sessionId: string, fileName: string): string {
	return `${sessionDir(sessionId)}${fileName}`;
}

export function sessionStorageItems(
	sessionId: string,
	files: Record<string, string>,
): Record<string, string> {
	return Object.fromEntries(
		Object.entries(files).map(([fileName, content]) => [
			sessionFileKey(sessionId, fileName),
			content,
		]),
	);
}
