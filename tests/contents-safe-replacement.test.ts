import { describe, it, expect } from "vitest";
import { checkWidgetChanges } from "../src/contents/contents-update.js";
describe("explicit widget detachment", () => {
 const a="00000000-0000-4000-8000-000000000001";
 const b="00000000-0000-4000-8000-000000000002";
 const c="00000000-0000-4000-8000-000000000003";
 it("preserves legacy additions",()=>expect(checkWidgetChanges([a],[a,b]).addedWidgetIds).toEqual([b]));
 it("preserves reordering",()=>expect(checkWidgetChanges([a,b],[b,a]).removedWidgetIds).toEqual([]));
 it("rejects accidental removal",()=>expect(()=>checkWidgetChanges([a,b],[a])).toThrow());
 it("allows explicit removal",()=>expect(checkWidgetChanges([a,b],[a],[b]).removedWidgetIds).toEqual([b]));
 it("allows replacement",()=>expect(checkWidgetChanges([a,b],[a,c],[b]).addedWidgetIds).toEqual([c]));
 it("rejects mismatched or extra IDs",()=>{expect(()=>checkWidgetChanges([a,b],[a],[a])).toThrow();expect(()=>checkWidgetChanges([a,b],[a],[b,c])).toThrow();});
 it("rejects duplicate approvals",()=>expect(()=>checkWidgetChanges([a,b],[a],[b,b])).toThrow());
});
