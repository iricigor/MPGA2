import assert from "node:assert/strict";
import test from "node:test";
import { createGreeting, firstNameOf } from "../src/greetings.ts";

const seen = (hour: number, name = "") => new Set([0, 0.4, 0.99].map((value) => createGreeting(name, () => value)(hour)));

test("good morning is said only in the morning", () => {
  for (const hour of [5, 11]) assert.deepEqual(seen(hour), new Set(["Hello!", "Welcome back!", "Good morning!"]));
  for (const hour of [0, 4, 12, 23]) assert.deepEqual(seen(hour), new Set(["Hello!", "Welcome back!"]));
});

test("every greeting includes the first name when it is known", () => {
  assert.deepEqual(seen(8, "Igor"), new Set(["Hello Igor!", "Welcome back Igor!", "Good morning Igor!"]));
});

test("a greeting stays for the visit until the morning ends", () => {
  let next = 0.99;
  const greeting = createGreeting("Igor", () => next);
  assert.equal(greeting(8), "Good morning Igor!");
  next = 0;
  assert.equal(greeting(9), "Good morning Igor!");
  assert.equal(greeting(12), "Hello Igor!");
  next = 0.99;
  assert.equal(greeting(12), "Hello Igor!");
});

test("only the first name of a profile is used, and never an email address", () => {
  assert.equal(firstNameOf({ firstName: " Igor ", lastName: "Iric" }), "Igor");
  assert.equal(firstNameOf({ firstName: "Mary Ann", lastName: "Smith" }), "Mary Ann");
  assert.equal(firstNameOf({ firstName: "Igor Iric", lastName: null }), "Igor");
  assert.equal(firstNameOf({ firstName: "igor@example.com", lastName: "" }), "");
  for (const firstName of [undefined, null, "", "  "]) assert.equal(firstNameOf({ firstName, lastName: "Iric" }), "");
});
