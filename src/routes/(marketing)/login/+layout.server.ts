import type { LayoutServerLoad } from "./$types"

// Inherit the verified root layout auth data; do not shadow it with a smaller shape.
export const load: LayoutServerLoad = ({ url }) => ({ url: url.origin })
