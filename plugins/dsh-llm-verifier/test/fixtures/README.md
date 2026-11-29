# Oracle fixture

`expected.json` contains answers produced by the **unmodified upstream Python
implementation** of [LLM-as-a-Verifier](https://github.com/llm-as-a-verifier/llm-as-a-verifier):
score extraction, both prompt texts, Bradley-Terry, every intermediate
Probabilistic Pivot Tournament value, and progress decoding.

`test/port.test.mjs` reads this file and compares the JavaScript port against
it case by case. The fixture is checked in so the tests stay offline and the
bundle has no dependency on a sibling checkout of the upstream project.

To regenerate it after an upstream change, run the fixture generator from a
checkout of the upstream package and replace `expected.json`. Regeneration is
a development step; it is never part of `npm test` and needs no API key.
