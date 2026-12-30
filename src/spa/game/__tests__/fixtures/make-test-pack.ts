import {
	type ContentPack,
	emptyContentPack,
	type WorldEntity,
} from "../../types.js";

export function makeTestPack(
	entities: WorldEntity[],
	overrides?: Partial<ContentPack>,
): ContentPack {
	return { ...emptyContentPack(), entities: [...entities], ...overrides };
}
