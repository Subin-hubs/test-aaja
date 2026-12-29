# Aaja

A to-do list with AI that runs free on Cloudflare and reminds you on your phone. "Aaja" means "today" in Nepali.

## Put it online

1. Put these files in a GitHub repository. `wrangler.jsonc` must be at the top level, not inside another folder. A private repository works.
2. Sign up at https://dash.cloudflare.com and open **Workers & Pages**.
3. Choose **Create application**, then the option to import a Git repository, and pick yours.
4. Keep the project name `aaja`. Leave the build command empty and the deploy command as `npx wrangler deploy`. Select **Deploy**.
5. Open the new Worker, then **Settings**, then **Variables and Secrets**, then **Add**. Choose the type **Secret** for each:
   - `APP_PASSWORD`: a long password only you know. At least 8 characters.
   - `AI_KEY`: a free Gemini key from https://aistudio.google.com/apikey, or a Claude key. Optional.
6. Select **Deploy**, then open the `workers.dev` address and sign in.

After this, every change you push to GitHub goes live by itself.

## On your phone

1. Open the `workers.dev` address and sign in.
2. Add it to the Home Screen and open it from the new icon. iPhone needs this step for notifications.
3. In the app: Settings, then **Allow notifications**. A test arrives in a few seconds.

If Android delays them, turn off battery optimization for your browser.

## What it does each day (change the times in Settings)

- 07:00 plans your day
- Before a task with a set time, and when a planned task should start: a reminder
- 20:00 shows what is left to finish tonight
- 23:00 last call for anything unfinished, which then moves to tomorrow
- Saturday 19:00 weekly review

A day counts toward your streak when you finish at least one task.

## Keep it private

Never put your password or keys in these files. If you change `APP_PASSWORD`, every device is signed out. With an AI key, your tasks are sent to that AI service. Google may use what you send on its free tier to improve its products.

## The code

- `src/core.js`: the rules for tasks, plans, reminders and streaks
- `src/worker.js`: sign-in, saving and the alarm that sends reminders
- `src/push.js`: notifications
- `src/ai.js`: the AI instructions and models
- `public/`: how the app looks and behaves
