import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: () => null,
      setItem: () => undefined,
    },
    configurable: true,
  });
});

import {
  filterSettingsNavigationGroups,
  type SettingsNavigationContext,
  type SettingsNavigationGroup,
} from "./settings-navigation";
import { groupedData } from "./settings-sidebar";

vi.mock("@/main.tsx", () => ({
  queryClient: {
    prefetchQuery: vi.fn(),
  },
}));

const Icon = () => null;

const groups: SettingsNavigationGroup[] = [
  {
    heading: "Account",
    items: [
      { label: "Profile", icon: Icon, path: "/settings/account/profile" },
    ],
  },
  {
    heading: "Workspace",
    items: [
      { label: "General", icon: Icon, path: "/settings/workspace" },
      { label: "Members", icon: Icon, path: "/settings/members" },
      { label: "AI settings", icon: Icon, path: "/settings/ai", role: "admin" },
    ],
  },
  {
    heading: "System",
    items: [{ label: "License", icon: Icon, path: "/settings/license" }],
  },
];

describe("filterSettingsNavigationGroups", () => {
  it("keeps account settings and hides the workspace group for members", () => {
    const visibleGroups = filterSettingsNavigationGroups(groups, {
      isAdmin: false,
      isOwner: false,
      isMember: true,
      isCloud: false,
    });

    expect(visibleGroups.map((group) => group.heading)).toEqual(["Account"]);
  });

  it("shows workspace settings for admins", () => {
    const visibleGroups = filterSettingsNavigationGroups(groups, {
      isAdmin: true,
      isOwner: false,
      isMember: false,
      isCloud: false,
    });

    expect(visibleGroups.map((group) => group.heading)).toEqual([
      "Account",
      "Workspace",
      "System",
    ]);
    expect(visibleGroups[1].items.map((item) => item.label)).toEqual([
      "General",
      "Members",
      "AI settings",
    ]);
  });

  it("shows owner-only workspace settings to owners", () => {
    const visibleGroups = filterSettingsNavigationGroups(groups, {
      isAdmin: true,
      isOwner: true,
      isMember: false,
      isCloud: false,
    });

    expect(visibleGroups.some((group) => group.heading === "Workspace")).toBe(
      true,
    );
  });

  it("keeps Security & SSO visible to admins without a paid feature gate", () => {
    const workspaceGroup = groupedData.find(
      (group) => group.heading === "Workspace",
    );
    const securityItem = workspaceGroup?.items.find(
      (item) => item.label === "Security & SSO",
    );

    expect(securityItem).toMatchObject({
      path: "/settings/security",
      role: "admin",
    });
    expect(securityItem?.feature).toBeUndefined();
  });

  it("shows MCP access to members only when the workspace MCP toggle is on", () => {
    const member = {
      isAdmin: false,
      isOwner: false,
      isMember: true,
      isCloud: false,
    };

    const accountLabels = (context: SettingsNavigationContext) =>
      filterSettingsNavigationGroups(groupedData, context)
        .find((group) => group.heading === "Account")
        ?.items.map((item) => item.label);

    expect(accountLabels({ ...member, isMcpEnabled: true })).toContain(
      "MCP access",
    );
    expect(accountLabels(member)).not.toContain("MCP access");
  });

  it("hides license-locked items from members and keeps them for admins", () => {
    const labels = (context: SettingsNavigationContext) =>
      filterSettingsNavigationGroups(groupedData, context).flatMap((group) =>
        group.items.map((item) => item.label),
      );
    const member = {
      isAdmin: false,
      isOwner: false,
      isMember: true,
      isCloud: false,
    };
    const owner = {
      ...member,
      isAdmin: true,
      isOwner: true,
      isMember: false,
    };

    expect(labels({ ...member, hasFeature: () => false })).not.toContain(
      "API keys",
    );
    expect(labels({ ...member, hasFeature: () => true })).toContain("API keys");
    expect(labels({ ...owner, hasFeature: () => false })).toEqual(
      expect.arrayContaining([
        "API keys",
        "API management",
        "Verified pages",
        "Audit log",
      ]),
    );
  });
});
