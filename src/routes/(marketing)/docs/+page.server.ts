import { documents } from "#lib/data/docsData.ts"
export const load = () => ({ documents: documents.map((doc,i) => ({ ...doc, href: i===0 ? "/samples/hoverboard.txt" : "/samples/timeline.txt" })) })
