import { buildSearchIndex } from "#lib/build_index.ts"
export const load = async () => ({searchPayload: await buildSearchIndex()})
