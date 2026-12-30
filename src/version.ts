import manifest from "../package.json" with { type: "json" }

/** The version of PostuiSQL, as written in `package.json`. */
export const version: string = manifest.version
