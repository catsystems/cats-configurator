// Cheerio's selectors still expect the isTag re-export removed in domutils 4.
export * from "domutils";
export { isTag } from "domhandler";
