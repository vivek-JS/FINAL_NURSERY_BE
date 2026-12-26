# Chat pipeline

dedupe → session → rule-parser → LLM (optional) → resolve → validate → summary → confirm → save.

Cases C01–C14, voice V01–V04 in code/tests.

Rule parser: `chat/rule-parser.js`. LLM fallback: `llm/parser.js` + `llm/schemas.js`. Voice: `llm/speech.js`.