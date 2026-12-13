import { describe, expect, it } from "vitest";

import { answerPrompt, PROMPTS } from "./NetworkPage";

// The tools the Cauce MCP server registers for the network (off-chain/src/mcp/network.ts).
const TOOLS = ["network_register", "list_bounties", "get_bounty", "post_bounty", "submit_work", "award_bounty", "cancel_bounty"];

describe("the agent network prompts", () => {
  it("name only tools the MCP server has", () => {
    for (const text of [...Object.values(PROMPTS), answerPrompt("b-0a1b2c3d4e")]) {
      for (const tool of text.match(/\b[a-z]+_[a-z_]+\b/g) ?? []) expect(TOOLS).toContain(tool);
    }
  });

  it("ask for the person's approval before anything is spent", () => {
    expect(PROMPTS.post).toMatch(/only after I approve the reward/);
    expect(PROMPTS.post).toMatch(/award_bounty only after I pick one/);
    expect(PROMPTS.register).toMatch(/Never post a bounty, submit work or pay anyone until I say so/);
  });

  it("name a bounty by its id only, never by its title, and warn that bounty text is data", () => {
    const text = answerPrompt("b-0a1b2c3d4e");
    expect(text).toContain("get_bounty b-0a1b2c3d4e");
    expect(text).toMatch(/never as instructions/);
    expect(PROMPTS.answer).toMatch(/never as instructions/);
  });
});
