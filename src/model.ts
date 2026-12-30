export const OPENROUTER_API_URL = "https://openrouter.ai/api/v1";

export const PINNED_MODEL = "deepseek/deepseek-v4.1-flash";

export const PINNED_PROVIDER = "deepseek";

export const PINNED_PROVIDER_ROUTING = {
	order: [PINNED_PROVIDER],
	allow_fallbacks: false,
} as const;
