import { describe, expect, it } from "vitest";
import { byProject, onlyProject } from "../../src/core/agenda.js";
import type { Agenda, AgendaItem, ClosedItem } from "../../src/core/agenda.js";
import type { YourTurnItem } from "../../src/core/your-turn.js";

const TODAY = "2026-12-24";

const check = (project: string, due: string, root = `/work/${project}`): AgendaItem => ({
  project,
  root,
  dir: `${root}/.aftercheck`,
  isPrivate: false,
  id: `${due}-${project}`,
  title: `${project} ${due}`,
  due,
  expect: "Fine",
  checks: [],
});

const turn = (project: string, text: string): YourTurnItem => ({ id: `turn-${text}`, kind: "list", text, project, root: `/work/${project}`, at: `${TODAY}T08:00:00Z`, isEarlier: false });
const result = (project: string): ClosedItem => ({ project, root: `/work/${project}`, id: "x", title: "Old", closed: "2026-12-20", result: "pass" });

function agenda(parts: Partial<Agenda>): Agenda {
  return { today: TODAY, yourTurn: [], earlier: [], overdue: [], dueToday: [], thisWeek: [], later: [], closed: [], problems: [], ...parts };
}

describe("byProject", () => {
  it("puts what's due first, then what waits for the user, then the next check", () => {
    const groups = byProject(
      agenda({
        overdue: [check("late", "2026-12-20")],
        dueToday: [check("today", TODAY)],
        thisWeek: [check("soon", "2026-12-26")],
        later: [check("far", "2027-02-01"), check("late", "2027-03-01")],
        yourTurn: [turn("waiting", "a"), turn("soon", "b")],
        closed: [result("old"), result("late")],
      }),
    );
    expect(groups.map(({ project, dueCount, open, yourTurn, closed }) => [project, dueCount, open.length, yourTurn.length, closed.length])).toEqual([
      ["late", 1, 2, 0, 1],
      ["today", 1, 1, 0, 0],
      ["soon", 0, 1, 1, 0],
      ["waiting", 0, 0, 1, 0],
      ["far", 0, 1, 0, 0],
      ["old", 0, 0, 0, 1],
    ]);
  });

  it("keeps two projects with the same name apart", () => {
    expect(byProject(agenda({ dueToday: [check("web", TODAY, "/work/a/web"), check("web", TODAY, "/work/b/web")] }))).toHaveLength(2);
  });
});

describe("onlyProject", () => {
  it("finds a project by a part of its name", () => {
    const only = onlyProject(agenda({ dueToday: [check("Web-Shop", TODAY), check("notes", TODAY)], yourTurn: [turn("notes", "a")], closed: [result("Web-Shop")] }), "shop");
    expect([only.dueToday.length, only.yourTurn.length, only.closed.length]).toEqual([1, 0, 1]);
  });
});
