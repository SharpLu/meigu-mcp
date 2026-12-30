import { beforeEach } from "vitest";
import { holdSiteNames, type SiteNames } from "../site-names.js";
import saved from "./fixtures/site-names.json";

export const SAVED_NAMES: SiteNames = { investors: saved.gurus, members: saved.members, tickers: saved.tickers };

beforeEach(() => holdSiteNames(SAVED_NAMES));
