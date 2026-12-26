// Cloudflare takes only handlers from the main file: a constant exported from
// here stops the whole site from starting. Everything lives in list.js.
export { default } from "./list.js";
