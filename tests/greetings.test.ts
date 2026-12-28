import assert from "node:assert/strict";
import test from "node:test";
import { createGreeting, greetingChoice, pickGreeting } from "../src/greetings.ts";

const seen = (hour: number) => new Set([0, 0.4, 0.99].map((value) => pickGreeting("varied", hour, () => value)));

test("good morning is said only in the morning", () => {
  for (const hour of [5, 11]) assert.deepEqual(seen(hour), new Set(["Hello", "Welcome back", "Good morning"]));
  for (const hour of [0, 4, 12, 23]) assert.deepEqual(seen(hour), new Set(["Hello", "Welcome back"]));
});

test("a greeting stays for the visit until the choice changes or the morning ends", () => {
  let next = 0.99;
  const greeting = createGreeting(() => next);
  assert.equal(greeting(8), "Good morning");
  next = 0;
  assert.equal(greeting(9), "Good morning");
  assert.equal(greeting(12), "Hello");
  next = 0.99;
  assert.equal(greeting(12), "Hello");
  greetingChoice.value = "welcome-back";
  assert.equal(greeting(12), "Welcome back");
  greetingChoice.value = "off";
  assert.equal(greeting(8), "");
  greetingChoice.value = "varied";
});
