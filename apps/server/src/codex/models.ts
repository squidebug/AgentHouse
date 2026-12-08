import type { CliModel } from '@agenthouse/protocol';
import { obj } from '../claude/json';

// The models a Codex CLI offers, as it lists them itself. `codex debug models --bundled` prints the
// list that came with the program, as JSON, and asks the network for nothing (seen in 0.174.0; a
// Codex without the command refuses the arguments and starts nothing):
//   { "models": [{ "slug": "gpt-6.2-sol", "display_name": …, "visibility": "list" | "hide",
//     "priority": 1, "supported_reasoning_levels": [{ "effort": "low", … }, …], … }, …] }
// `slug` is the name `-m` takes and the conversation's file writes. `visibility` says whether Codex
// offers the model for choosing (`/model`), `priority` in which place, lowest first.

/** What asks a Codex for the list. `--bundled`: the one it ships with, nothing fetched. */
export const MODELS_ARGS: readonly string[] = ['debug', 'models', '--bundled'];

// The list is a megabyte of 0.174.0 (each model comes with its prompts).
export const MODELS_BYTES = 16 * 1024 * 1024;

// A name a launch takes for a model, and a level as it goes into `-c model_reasoning_effort="…"`:
// what a session is started with is never whatever a program printed.
const NAME = /^[A-Za-z0-9][\w.:-]{0,79}$/;
const LEVEL = /^[a-z]{1,20}$/;
const MOST = 100;

/**
 * The models Codex offers for choosing, in its order, each with the effort levels it takes, lowest
 * first as Codex lists them. Whatever is not of the shape above is left out: a list that reads as
 * nothing is no list, and the model is typed.
 */
export function listedModels(printed: string): CliModel[] {
  let catalog: unknown;
  try {
    catalog = JSON.parse(printed);
  } catch {
    return [];
  }
  const entries = obj(catalog)?.models;
  if (!Array.isArray(entries)) return [];
  const listed: Array<{ model: CliModel; priority: number; at: number }> = [];
  entries.forEach((value, at) => {
    const entry = obj(value);
    const id = entry?.slug;
    if (!entry || entry.visibility !== 'list' || typeof id !== 'string' || !NAME.test(id) || listed.some((one) => one.model.id === id)) return;
    const levels = Array.isArray(entry.supported_reasoning_levels) ? entry.supported_reasoning_levels : [];
    const efforts = levels.map((level) => obj(level)?.effort ?? level).filter((level): level is string => typeof level === 'string' && LEVEL.test(level));
    const priority = typeof entry.priority === 'number' && Number.isFinite(entry.priority) ? entry.priority : Number.MAX_SAFE_INTEGER;
    listed.push({ model: { id, efforts: [...new Set(efforts)] }, priority, at });
  });
  return listed
    .sort((a, b) => a.priority - b.priority || a.at - b.at)
    .slice(0, MOST)
    .map((one) => one.model);
}
