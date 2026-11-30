import { describe, expect, it } from "vitest";
import { sortByPriority } from "../src/format";

const rows = [
  { id: "1", priority: "b" }, { id: "2", priority: "not_assessed" }, { id: "3", priority: "a" },
  { id: "4", priority: "c" }, { id: "5", priority: "a" },
];
const ids = (r: { id: string }[]) => r.map((x) => x.id).join(",");

describe("sortByPriority", () => {
  it("keeps the server order when no sort is chosen", () => {
    expect(ids(sortByPriority(rows, ""))).toBe("1,2,3,4,5");
  });
  it("sorts A to C, keeping ties in order and Not assessed last", () => {
    expect(ids(sortByPriority(rows, "asc"))).toBe("3,5,1,4,2");
  });
  it("sorts C to A with Not assessed still last", () => {
    expect(ids(sortByPriority(rows, "desc"))).toBe("4,1,3,5,2");
  });
  it("does not change the input array", () => {
    sortByPriority(rows, "asc");
    expect(ids(rows)).toBe("1,2,3,4,5");
  });
});
