import test from "node:test";
import assert from "node:assert/strict";
import {
  looksLikeReadyPlantsPendingMessage,
  parseReadyDateToken,
  parseReadyPlantsWhatsappMessage,
} from "../services/readyPlantsWhatsappParser.service.js";

const TODAY = "2026-12-27";

test("12/12 without a year rolls to the next year after that day has passed", () => {
  assert.equal(parseReadyDateToken("12/12", TODAY), "2027-12-12");
  assert.equal(parseReadyDateToken("12/1/2027", TODAY), "2027-01-12");
  assert.equal(parseReadyDateToken("28/12", TODAY), "2026-12-28");
});

test("upcoming line keeps nursery, qty, and ready date", () => {
  const parsed = parseReadyPlantsWhatsappMessage("upcoming W-46 AN 7000 12/12", { todayYmd: TODAY });
  assert.equal(parsed.kind, "add");
  assert.equal(parsed.lines.length, 1);
  assert.equal(parsed.lines[0].rawVariety, "W-46");
  assert.equal(parsed.lines[0].nurseryCode, "AN");
  assert.equal(parsed.lines[0].plants, 7000);
  assert.equal(parsed.lines[0].readyDate, "2027-12-12");
});

test("full year date and several lines parse together", () => {
  const parsed = parseReadyPlantsWhatsappMessage(
    "upcoming W-46 AN 7000 12/1/2027\nVikram 77 AN 5000 15/1/2027",
    { todayYmd: TODAY }
  );
  assert.equal(parsed.kind, "add");
  assert.equal(parsed.lines.length, 2);
  assert.equal(parsed.lines[0].readyDate, "2027-01-12");
  assert.equal(parsed.lines[1].rawVariety, "Vikram 77");
  assert.equal(parsed.lines[1].plants, 5000);
  assert.equal(parsed.lines[1].readyDate, "2027-01-15");
});

test("the upcomming spelling is accepted", () => {
  assert.equal(looksLikeReadyPlantsPendingMessage("upcomming W-46 AN 7000 12/12"), true);
  const parsed = parseReadyPlantsWhatsappMessage("upcomming W-46 AN 7,000 12/1/2027", { todayYmd: TODAY });
  assert.equal(parsed.lines[0].plants, 7000);
});

test("cancel upcoming keeps the ready date and leftover words", () => {
  const parsed = parseReadyPlantsWhatsappMessage("cancel upcoming 12/1/2027 W-46", { todayYmd: TODAY });
  assert.equal(parsed.kind, "cancel");
  assert.equal(parsed.readyDate, "2027-01-12");
  assert.deepEqual(parsed.leftover, ["W-46"]);
});

test("a bare nursery line is an upcoming ready-plant entry", () => {
  const parsed = parseReadyPlantsWhatsappMessage("W-46 AN 7000 12/1/2027", { todayYmd: TODAY });
  assert.equal(looksLikeReadyPlantsPendingMessage("W-46 AN 7000 12/1/2027", { todayYmd: TODAY }), true);
  assert.equal(parsed.kind, "add");
  assert.equal(parsed.lines[0].rawVariety, "W-46");
  assert.equal(parsed.lines[0].nurseryCode, "AN");
  assert.equal(parsed.lines[0].plants, 7000);
  assert.equal(parsed.lines[0].readyDate, "2027-01-12");
});

test("excess sowing text is not an upcoming ready-plant message", () => {
  assert.equal(looksLikeReadyPlantsPendingMessage("excess 28/12/26 W-46 30000"), false);
  assert.equal(parseReadyPlantsWhatsappMessage("gh pending\nghtaiwan 3000"), null);
});
