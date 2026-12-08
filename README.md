# Learning Tool

A study app like Anki with a skill tree: topics broken into concepts, material per concept,
Claude turns it into flashcards and quiz questions, FSRS schedules reviews, and a daily plan
works back from your exam date.

Open it at the GitHub Pages address of this repository and install it on your phone
(Safari → Share → Add to Home Screen) or computer (Chrome/Edge install icon, Safari → File → Add to Dock).

* Data lives on each device and syncs through your own Supabase project when you sign in (`js/config.js`).
* AI runs on a key you enter once per device in Settings: a free Gemini key (aistudio.google.com), a free Groq or OpenRouter key, or a paid Claude key. Keys stay on the device. Loading web pages needs a Claude key; otherwise paste the text.
* AI answers are checked before they are saved (quality.js). When a card or question breaks a rule, the problems go back to the AI once for a fix, so small free models still write good cards.

## Exam profile

Each topic can have an exam profile: a short, editable text about the real exam (question types, depth, wording style, frequent topics).
Open **Topic settings**, paste a sample exam, a summary of one or a link, and the AI writes or refines the profile. New scenario questions,
mock exam questions and flashcards follow it. Questions that allow several correct answers are supported. PL-300 topics start with a profile
written from the official practice assessment.

## Tests

* `node --test tests/*.test.mjs` runs the logic tests.
* `python3 tests/e2e_providers.py` checks Gemini, Groq/OpenRouter, the fix-up round and that keys stay on the device.
* `python3 tests/e2e.py` opens the app in headless Chromium with a faked Claude API and walks through the profile, the daily session, the mock exam and the card editor (needs Playwright with Chromium).

This repository is the source of the app: there is no build step, the files are served as they are.
