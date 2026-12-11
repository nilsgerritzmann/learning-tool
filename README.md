# Learning Tool

A study app like Anki with a skill tree: topics broken into concepts, material per concept,
Claude turns it into flashcards and quiz questions, FSRS schedules reviews, and a daily plan
works back from your exam date.

Open it at the GitHub Pages address of this repository and install it on your phone
(Safari → Share → Add to Home Screen) or computer (Chrome/Edge install icon, Safari → File → Add to Dock).

* A new topic starts from your documents. Drop lecture slides, past exams and a syllabus into the three fields on **New topic**. PDF, PowerPoint, Word, Markdown and text files are read in the browser (`js/files.js`, pdf.js for PDF, a small zip reader for Office), so uploading a whole lecture costs no AI. With one script (PDF, PowerPoint or Word) and no outline document, one call builds a knowledge tree from a compact page index: chapters, sections with their pages, and the concepts of each section. The sections get the pages of the script as their material and every card names its concept. Otherwise one call reads only the structure (a syllabus in full, otherwise the section titles) and proposes a learning path, which you edit as plain text before the topic is created. The documents stay with the topic, section by section, ready for making cards later.
* Data lives on each device and syncs through your own Supabase project when you sign in (`js/config.js`).
* AI runs on keys you enter once per device in Settings. Add several free AIs (Gemini, Groq, OpenRouter, Cerebras or any OpenAI-compatible service) as a list. They are tried from top to bottom, and the app moves to the next one when a free limit is used up, a service is busy or a key is rejected. An AI that just failed is skipped for a few minutes. A paid Claude API key also works (Settings: Free AIs, Paid API or Off). Keys stay on the device, never in backups or sync (the order of the list does sync). Screenshots go to Gemini first. Loading a link uses the free Jina Reader (r.jina.ai, no key); if that fails, Gemini's URL context tool or a Claude key; otherwise paste the text.
* **Add a module.** Tap ＋ and paste the link to a Microsoft Learn module (or its text or a screenshot). **Quiz questions** is the default: the AI writes 7 exam-style questions in the style of the topic's exam profile, 5 on the text and 2 marked "Beyond the module". **Add to training** puts all of them into your deck; they come up in the daily session and FSRS brings each one back like any card. **Flashcards** is the second choice, for facts you want to recall exactly. Modules learned only with questions count in mastery and in the plan.
* AI answers are checked before they are saved (quality.js). When a card or question breaks a rule, the problems go back to the AI once for a fix, so small free models still write good cards.

## Exam profile

Each topic can have an exam profile: a short, editable text about the real exam (question types, depth, wording style, frequent topics).
Open **Topic settings**, paste a sample exam, a summary of one or a link, and the AI writes or refines the profile. New scenario questions,
mock exam questions and flashcards follow it. Questions that allow several correct answers are supported. PL-300 topics start with a profile
written from the official practice assessment.

## Cards from a lecture script

Topics made with New topic get their cards from the script pipeline: `pipeline/` holds rules, prompts and schemas, `js/pipeline.js` writes a section's cards over the chain of AIs (generate, fill gaps, fact check, test against the exam questions of the section), `js/scriptcards.js` checks after every step that no page and no exam question is lost. Past exams and question catalogues are read once per topic and assigned to sections. The script PDF stays on the device (`js/localfiles.js`) so tables and diagrams can go to Gemini as pictures and onto the answer side of a card. `tools/karten-test.html` runs the full pipeline on chosen slide ranges for comparisons. See `pipeline/BAUANLEITUNG.md`.

## Tests

* `node --test tests/*.test.mjs` runs the logic tests.
* `python3 tests/e2e_providers.py` checks the chain (Gemini, Groq, switching on limits, resting, screenshots), loading a link with Gemini, the fix-up round and that keys stay on the device.
* `python3 tests/e2e_modquiz.py` pastes a module, answers the 7 questions and checks that wrong ones come back.
* `python3 tests/e2e_tree.py` builds a topic from one script: knowledge tree, edited tree text, material by pages and cards with their concept.
* `python3 tests/e2e_pipeline.py` runs the script-to-cards pipeline on a small PDF with a faked Gemini that forgets slides and questions, and checks that they are caught and filled.
* `python3 tests/e2e.py` opens the app in headless Chromium with a faked Claude API and walks through the profile, the daily session, the mock exam and the card editor (needs Playwright with Chromium).

This repository is the source of the app: there is no build step, the files are served as they are.

* **New per day** (Settings) limits how many new flashcards and questions together start each day (default 20). Reviews are never limited: every due card and question comes.
* Settings save by themselves. Light, dark or automatic theme can be chosen in Settings.
