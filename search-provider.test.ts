import { expect, test } from "bun:test";
import { existingSearchProvider } from "./search-provider.ts";

test("replaces DuckDuckGo or any functional non-Baidu search provider", () => {
  expect(existingSearchProvider([
    { name: "No Search", url: "http://%s" },
    { default: true, name: "DuckDuckGo", url: "https://duckduckgo.com/?q=%s" },
  ])).toBeNull();
  expect(existingSearchProvider([
    { name: "No Search", url: "http://%s" },
    { default: true, name: "Brave Search", url: "https://search.brave.com/search?q=%s" },
  ])).toBeNull();
});

test("repairs a missing or No Search default", () => {
  expect(existingSearchProvider([])).toBeNull();
  expect(existingSearchProvider([
    { default: true, name: "No Search", url: "http://%s" },
  ])).toBeNull();
});

test("recognizes an existing Baidu default", () => {
  expect(existingSearchProvider([
    { default: true, name: "百度", url: "https://www.baidu.com/s?wd=%s" },
  ])).toEqual({ status: "already-default", engine: "百度" });
});

test("requires an official HTTPS Baidu query URL", () => {
  for (const url of [
    "https://search.example/?q=%s",
    "http://www.baidu.com/s?wd=%s",
    "https://www.baidu.com.evil.example/s?wd=%s",
  ]) {
    expect(existingSearchProvider([
      { default: true, name: "百度", url },
    ])).toBeNull();
  }
});
