import { describe, expect, it } from "vitest";
import { mapMcpToolToGeminiTool } from "../../src/agent/gemini-client.js";
import { redactSecrets } from "../../src/agent/redact.js";
import { buildGenieSystemPrompt } from "../../src/agent/system-prompt.js";

describe("Genie agent helper unit tests", () => {
  it("redacts API keys, Bearer JWTs, and database URLs from error strings", () => {
    const raw =
      "Failed calling https://api.example with AIzaSyDUMMY1234567890abcdefghij and Bearer eyJhbGciOi.payload.sig and postgresql://user:pass@localhost:5433/db";
    const redacted = redactSecrets(raw);
    expect(redacted).not.toContain("AIzaSyDUMMY1234567890abcdefghij");
    expect(redacted).not.toContain("eyJhbGciOi.payload.sig");
    expect(redacted).not.toContain("user:pass");
    expect(redacted).toContain("[REDACTED_API_KEY]");
    expect(redacted).toContain("Bearer [REDACTED]");
    expect(redacted).toContain("[REDACTED_DB_URL]");
  });

  it("builds a profile-aware system prompt enforcing injection and approval guardrails", () => {
    const prompt = buildGenieSystemPrompt({
      name: "Asha",
      diet: "jain",
      allergens: ["gluten", "peanut"],
      city: "Mumbai",
      budget: 400,
      deliveryAddress: null,
    });
    expect(prompt).toContain("Diet: jain");
    expect(prompt).toContain("gluten, peanut");
    expect(prompt).toContain("Mumbai");
    expect(prompt).toContain("₹400");
    expect(prompt).toContain("untrustedDescription");
    expect(prompt).toContain("221B Baker Street");
    expect(prompt).toContain("₹2000");
    expect(prompt).toContain("spice_level");
    expect(prompt).toContain("Cannot".toLowerCase() === "cannot" ? "CANNOT approve orders yourself" : "");
    expect(prompt).toContain("estimated");
    expect(prompt).toContain("cityHasCuisine: false");
    expect(prompt).toContain("Stop searching early");
  });

  it("maps MCP tool JSON schemas into Gemini function declarations", () => {
    const geminiTool = mapMcpToolToGeminiTool({
      name: "place_order",
      description: "Place an approved order",
      inputSchema: {
        type: "object",
        properties: {
          confirmationId: { type: "string", format: "uuid" },
        },
        required: ["confirmationId"],
      },
    });
    expect(geminiTool).toEqual({
      type: "function",
      name: "place_order",
      description: "Place an approved order",
      parameters: {
        type: "object",
        properties: {
          confirmationId: { type: "string", format: "uuid" },
        },
        required: ["confirmationId"],
      },
    });
  });
});
