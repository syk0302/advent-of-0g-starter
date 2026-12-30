
// Door VI: memory-powered gift list tools.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import type OpenAI from "openai";
import { MODEL, createClient, loadConfig, systemMessage } from "./lib/client.js";
import { GIFTS_PATH, logTurn } from "./lib/log.js";

type Gift = { person: string; gift: string; added: string };

type Goal = { goal: string; added: string };

const GOALS_PATH = "data/ai-goals.json";

const tools: OpenAI.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "add_to_gift_list",
      description: "Add a gift idea for a person to the user's gift list.",
      parameters: {
        type: "object",
        properties: {
          person: { type: "string", description: "Who the gift is for" },
          gift: { type: "string", description: "The gift idea" },
        },
        required: ["person", "gift"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "add_remembered_wish_to_gift_list",
      description:
        "Search the user's long-term memory for their Christmas wish and add the remembered wish to their gift list. Use this when the user asks to add the gift or wish they previously mentioned.",
      parameters: {
        type: "object",
        properties: {},
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "save_ai_development_goal",
      description:
        "Save the user's AI development goal to their personal goals list.",
      parameters: {
        type: "object",
        properties: {
          goal: {
            type: "string",
            description: "The user's AI development goal",
          },
        },
        required: ["goal"],
      },
    },
  },
];

function readGifts(): Gift[] {
  return existsSync(GIFTS_PATH)
    ? (JSON.parse(readFileSync(GIFTS_PATH, "utf8")) as Gift[])
    : [];
}

async function runTool(name: string, rawArgs: string): Promise<string> {
  if (name === "add_to_gift_list") {
    const args = JSON.parse(rawArgs || "{}") as Partial<Gift>;
    if (!args.person || !args.gift) {
      return JSON.stringify({ ok: false, error: "person and gift are required" });
    }
    const gifts = readGifts();
    gifts.push({
      person: args.person,
      gift: args.gift,
      added: new Date().toISOString(),
    });
    mkdirSync("data", { recursive: true });
    writeFileSync(GIFTS_PATH, JSON.stringify(gifts, null, 2));
    return JSON.stringify({
      ok: true,
      count: gifts.length,
      list: gifts.map((g) => `${g.person}: ${g.gift}`),
    });
  }

  if (name === "save_ai_development_goal") {
    const args = JSON.parse(rawArgs || "{}") as Partial<Goal>;

    if (!args.goal) {
      return JSON.stringify({
        ok: false,
        error: "goal is required",
      });
    }

    const goals: Goal[] = existsSync(GOALS_PATH)
      ? (JSON.parse(readFileSync(GOALS_PATH, "utf8")) as Goal[])
      : [];

    goals.push({
      goal: args.goal,
      added: new Date().toISOString(),
    });

    mkdirSync("data", { recursive: true });
    writeFileSync(GOALS_PATH, JSON.stringify(goals, null, 2));

    return JSON.stringify({
      ok: true,
      count: goals.length,
      savedGoal: args.goal,
      message: "AI development goal saved successfully.",
    });
  }

  if (name === "add_remembered_wish_to_gift_list") {
    const memoryResult = await client.chat.completions.create({
      model: MODEL,
      messages: [
        {
          role: "user",
          content:
            "Search my long-term memory for my Christmas wish. Return one concise sentence describing the wish I actually expressed. Do not invent a physical product or add details that I did not mention. If no wish is found, reply exactly: NO_WISH_FOUND.",
        },
      ],
    });

    const wish = memoryResult.choices[0]?.message?.content?.trim() ?? "";
    if (!wish || wish.includes("NO_WISH_FOUND")) {
      return JSON.stringify({
        ok: false,
        error: "No Christmas wish was found in long-term memory.",
      });
    }

    const gifts = readGifts();
    const person = "sykmaster";

    if (gifts.some((g) => g.person === person && g.gift === wish)) {
      return JSON.stringify({
        ok: true,
        alreadyExists: true,
        wish,
        message: "This remembered wish is already on the list.",
      });
    }

    gifts.push({
      person,
      gift: wish,
      added: new Date().toISOString(),
    });
    mkdirSync("data", { recursive: true });
    writeFileSync(GIFTS_PATH, JSON.stringify(gifts, null, 2));

    return JSON.stringify({
      ok: true,
      wish,
      count: gifts.length,
      message: "Remembered Christmas wish added to the gift list.",
    });
  }

  return JSON.stringify({ ok: false, error: `unknown tool ${name}` });
}

const config = loadConfig();
const client = createClient(config);
const messages: OpenAI.ChatCompletionMessageParam[] = [
  {
    role: "system",
    content: `${systemMessage(config)} You can manage a gift list with add_to_gift_list. When the user asks to add a previously remembered Christmas wish, use add_remembered_wish_to_gift_list. When the user asks to save or record an AI development goal, use save_ai_development_goal.`,
  },
];

async function turn(text: string): Promise<void> {
  messages.push({ role: "user", content: text });
  logTurn("user", text);

  for (let step = 0; step < 5; step++) {
    const res = await client.chat.completions.create({
      model: MODEL,
      messages,
      tools,
    });
    const msg = res.choices[0]?.message;
    if (!msg) return;

    messages.push(msg);
    const calls = msg.tool_calls ?? [];

    if (!calls.length) {
      const reply = msg.content ?? "";
      console.log(`${config.name}: ${reply}\n`);
      logTurn("assistant", reply);
      return;
    }

    for (const call of calls) {
      if (call.type !== "function") continue;
      const result = await runTool(call.function.name, call.function.arguments);
      console.log(
        `  [tool] ${call.function.name}(${call.function.arguments}) -> ${result}`,
      );
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: result,
      });
    }
  }
}

const once = process.argv.slice(2).join(" ").trim();
if (once) {
  await turn(once);
} else {
  console.log(`Ask ${config.name} to add something to your gift list. Type /exit to stop.`);
  console.log(`Try: Add the gift I wished for to my list.\n`);

  const rl = createInterface({ input: stdin, output: stdout });
  while (true) {
    let text: string;
    try {
      text = (await rl.question("You: ")).trim();
    } catch {
      break;
    }
    if (!text) continue;
    if (text === "/exit" || text === "/quit") break;
    try {
      await turn(text);
    } catch (err) {
      console.error(`[error] ${(err as Error).message}`);
    }
  }
  rl.close();
}
