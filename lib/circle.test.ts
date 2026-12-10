import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addToGroup,
  circleChoices,
  circleEnabled,
  circleFieldsFromForm,
  communityUrl,
  ensureMember,
  listAccessGroups,
  memberGroupIds,
  memberToken,
  planCircleSync,
  removeFromGroup,
} from "@/lib/circle";

/**
 * The Circle client. Circle is a mocked `fetch`: what matters here is which
 * calls are made, in what order, and what is never called.
 */
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
function enable() {
  vi.stubEnv("CIRCLE_ADMIN_TOKEN", "admin-token");
  vi.stubEnv("CIRCLE_HEADLESS_TOKEN", "headless-token");
  vi.stubEnv("CIRCLE_COMMUNITY_URL", "https://home.example.test/");
}
type Call = { method: string; url: string; body: unknown; auth: string };
function stubFetch(handler: (c: Call) => Response) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const c: Call = {
        method: init.method ?? "GET",
        url: String(url),
        body: typeof init.body === "string" ? JSON.parse(init.body) : null,
        auth: String((init.headers as Record<string, string> | undefined)?.Authorization ?? ""),
      };
      calls.push(c);
      return handler(c);
    }),
  );
  return calls;
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("without tokens", () => {
  it("is switched off", () => {
    expect(circleEnabled()).toBe(false);
  });
});

describe("making sure a member exists", () => {
  it("uses the member Circle already has for that email, and changes nothing about them", async () => {
    enable();
    const calls = stubFetch(() => json(200, { id: 77, email: "a@example.test", name: "Ada" }));
    expect(await ensureMember("a@example.test", "Someone Else")).toBe(77);
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
    expect(calls[0].url).toContain("/api/admin/v2/community_members/search?email=a%40example.test");
    expect(calls[0].auth).toBe("Bearer admin-token");
  });

  it("creates one only after the search finds nobody, and lets Circle send its invitation", async () => {
    enable();
    const calls = stubFetch((c) => (c.method === "GET" ? json(404, { message: "Community member not found" }) : json(201, { community_member: { id: 91 } })));
    expect(await ensureMember("new@example.test", "New Person")).toBe(91);
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    expect(calls[1].url).toMatch(/\/api\/admin\/v2\/community_members$/);
    expect(calls[1].body).toEqual({ email: "new@example.test", name: "New Person", skip_invitation: false });
  });

  it("throws when Circle cannot answer, and never creates on a failed search", async () => {
    enable();
    const calls = stubFetch(() => json(500, { message: "boom" }));
    await expect(ensureMember("a@example.test", "Ada")).rejects.toThrow(/500/);
    expect(calls).toHaveLength(1);
  });
});

describe("groups", () => {
  it("reads the groups a member is in", async () => {
    enable();
    const calls = stubFetch(() => json(200, { records: [{ id: 5, name: "A", status: "active" }, { id: 9, name: "B", status: "active" }], has_next_page: false }));
    expect(await memberGroupIds(77)).toEqual([5, 9]);
    expect(calls[0].url).toContain("/api/admin/v2/community_members/77/access_groups?per_page=100");
  });

  it("adds a member to a group by id", async () => {
    enable();
    const calls = stubFetch(() => json(200, { message: "Member has been added" }));
    await addToGroup(5, 77);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toMatch(/\/api\/admin\/v2\/access_groups\/5\/community_members$/);
    expect(calls[0].body).toEqual({ community_member_id: 77 });
  });

  it("removes a member from a group, and only from a group", async () => {
    enable();
    const calls = stubFetch(() => json(200, { message: "Member removed" }));
    await removeFromGroup(5, 77);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("DELETE");
    expect(calls[0].url).toMatch(/\/api\/admin\/v2\/access_groups\/5\/community_members\?community_member_id=77$/);
  });

  it("counts a member who is already out of the group as removed", async () => {
    enable();
    stubFetch(() => json(404, { message: "Missing record: access group community member" }));
    await expect(removeFromGroup(5, 77)).resolves.toBeUndefined();
  });

  it("lists the active groups by name for the editor", async () => {
    enable();
    stubFetch(() => json(200, { records: [{ id: 5, name: "Founders", status: "active" }], has_next_page: false }));
    expect(await listAccessGroups()).toEqual([{ id: 5, name: "Founders" }]);
  });
});

describe("the sign-in ticket", () => {
  it("is asked for by member id with the headless token, never the admin one", async () => {
    enable();
    const calls = stubFetch(() => json(200, { access_token: "ticket", refresh_token: "r" }));
    expect(await memberToken(77)).toBe("ticket");
    expect(calls[0].url).toBe("https://app.circle.so/api/v1/headless/auth_token");
    expect(calls[0].auth).toBe("Bearer headless-token");
    expect(calls[0].body).toEqual({ community_member_id: 77 });
  });

  it("knows the community's address without a trailing slash", () => {
    enable();
    expect(communityUrl()).toBe("https://home.example.test");
  });
});

describe("what a sync has to do", () => {
  it("adds what is wanted and not held, removes what is held and not wanted", () => {
    expect(planCircleSync([1, 2, 3], [2, 4])).toEqual({ add: [1, 3], remove: [4] });
  });
  it("does nothing when they agree", () => {
    expect(planCircleSync([2, 1], [1, 2])).toEqual({ add: [], remove: [] });
  });
});

describe("the product form's Circle section", () => {
  const form = (entries: [string, string][]) => {
    const f = new FormData();
    for (const [k, v] of entries) f.append(k, v);
    return f;
  };

  it("is absent when the form had no Circle section, so the save leaves the stored groups alone", () => {
    expect(circleFieldsFromForm(form([["title", "x"], ["circleAccessGroupIds", "5"]]))).toBeUndefined();
  });

  it("reads the ticked groups as whole numbers, once each, and the landing space as a slug", () => {
    expect(circleFieldsFromForm(form([["circleFields", "1"], ["circleAccessGroupIds", "9"], ["circleAccessGroupIds", "5"], ["circleAccessGroupIds", "9"], ["circleAccessGroupIds", "x"], ["circleLandingSpace", "founders-2027"]])))
      .toEqual({ circleAccessGroupIds: [5, 9], circleLandingSpace: "founders-2027" });
  });

  it("is no groups and the community's home when nothing is ticked", () => {
    expect(circleFieldsFromForm(form([["circleFields", "1"], ["circleLandingSpace", ""]]))).toEqual({ circleAccessGroupIds: [], circleLandingSpace: null });
  });

  it("drops a landing space that is not a slug", () => {
    expect(circleFieldsFromForm(form([["circleFields", "1"], ["circleLandingSpace", "/c/x?y=1"]]))?.circleLandingSpace).toBeNull();
  });
});

describe("what the editor is given", () => {
  it("is nothing when Circle is not configured", async () => {
    expect(await circleChoices()).toBeNull();
  });

  it("says Circle is unreachable instead of offering an empty list to save over", async () => {
    enable();
    stubFetch(() => json(500, { message: "down" }));
    expect(await circleChoices()).toEqual({ reachable: false, groups: [], spaces: [] });
  });
});
