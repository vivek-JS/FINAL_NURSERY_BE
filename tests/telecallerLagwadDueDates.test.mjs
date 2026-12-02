import test from "node:test";
import assert from "node:assert/strict";
import { addDaysIST, daysBetweenIST, formatIstDay, startOfDayIST } from "../services/telecaller/istDay.js";
import { chipState } from "../services/telecaller/doseChips.js";
import { snapshotFromDose } from "../services/telecaller/scheduleRules.js";

/** Same rule as Dosage Configure: the field is the gap, offsetDays is the total from lagwad. */
function setDoseGap(doses, index, gap) {
  const safe = Math.max(0, Number(gap) || 0);
  const prev = index === 0 ? 0 : Number(doses[index - 1]?.offsetDays) || 0;
  const oldOffset = Number(doses[index]?.offsetDays) || 0;
  const nextOffset = index === 0 ? safe : prev + safe;
  const delta = nextOffset - oldOffset;
  if (!delta) return doses;
  return doses.map((dose, i) => (
    i < index ? dose : { ...dose, offsetDays: (Number(dose.offsetDays) || 0) + delta }
  ));
}

function formDoses(gaps) {
  let doses = gaps.map((gap, index) => ({
    doseNo: index + 1,
    offsetDays: 0,
    messages: { mr: `D${index + 1} message`, hi: `D${index + 1} message`, en: `D${index + 1} message` },
    inputs: [],
  }));
  gaps.forEach((gap, index) => {
    doses = setDoseGap(doses, index, gap);
  });
  return doses;
}

function tasksForLagwad(lagwadInput, doses) {
  const lagwad = startOfDayIST(lagwadInput);
  return doses.map((dose) => ({
    doseNo: dose.doseNo,
    status: "PENDING",
    lagwadDate: lagwad,
    dueDate: addDaysIST(lagwad, dose.offsetDays),
    snapshot: snapshotFromDose(dose),
  }));
}

test("days after previous dose land on the right lagwad dates", () => {
  const doses = formDoses([0, 15, 15, 15]);
  assert.deepEqual(doses.map((dose) => dose.offsetDays), [0, 15, 30, 45]);

  const tasks = tasksForLagwad("2026-11-26T00:00:00+05:30", doses);
  assert.deepEqual(
    tasks.map((task) => formatIstDay(task.dueDate)),
    ["26 Nov 2026", "11 Dec 2026", "26 Dec 2026", "10 Jan 2027"]
  );
  assert.deepEqual(
    tasks.slice(1).map((task, index) => daysBetweenIST(tasks[index].dueDate, task.dueDate)),
    [15, 15, 15]
  );
  for (const task of tasks) {
    assert.equal(task.dueDate.toISOString().slice(10), "T18:30:00.000Z");
    assert.equal(formatIstDay(task.lagwadDate), "26 Nov 2026");
    assert.equal(task.snapshot.offsetDays, doses[task.doseNo - 1].offsetDays);
    assert.equal(task.snapshot.messages.mr, `D${task.doseNo} message`);
  }
});

test("editing an earlier gap shifts every later dose", () => {
  let doses = formDoses([0, 15, 15, 15]);
  doses = setDoseGap(doses, 1, 10);
  assert.deepEqual(doses.map((dose) => dose.offsetDays), [0, 10, 25, 40]);

  doses = setDoseGap(doses, 2, 20);
  assert.deepEqual(doses.map((dose) => dose.offsetDays), [0, 10, 30, 45]);

  const tasks = tasksForLagwad("2026-11-26", doses);
  assert.deepEqual(
    tasks.map((task) => formatIstDay(task.dueDate)),
    ["26 Nov 2026", "06 Dec 2026", "26 Dec 2026", "10 Jan 2027"]
  );
  assert.deepEqual(
    tasks.slice(1).map((task, index) => daysBetweenIST(tasks[index].dueDate, task.dueDate)),
    [10, 20, 15]
  );
});

test("a date-only lagwad and an IST stamp are the same day", () => {
  const fromStamp = startOfDayIST("2026-11-26T00:00:00+05:30");
  const fromDay = startOfDayIST("2026-11-26");
  assert.equal(fromStamp.getTime(), fromDay.getTime());
  assert.equal(fromStamp.toISOString(), "2026-11-25T18:30:00.000Z");
  assert.equal(addDaysIST(fromStamp, 15).toISOString(), "2026-12-10T18:30:00.000Z");
});

test("dose chips follow the due day, not the gap", () => {
  const doses = formDoses([0, 15, 30]);
  const tasks = tasksForLagwad("2026-11-26T00:00:00+05:30", doses);
  const today = startOfDayIST("2026-11-26");
  assert.deepEqual(
    tasks.map((task) => chipState(task.status, task.dueDate, today)),
    ["DUE", "LOCKED", "LOCKED"]
  );
  const later = startOfDayIST("2026-12-20");
  assert.deepEqual(
    tasks.map((task) => chipState(task.status, task.dueDate, later)),
    ["OVERDUE", "OVERDUE", "LOCKED"]
  );
});
