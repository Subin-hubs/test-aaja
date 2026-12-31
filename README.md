# Aaja

A to-do list with AI that runs free on Cloudflare and reminds you on your phone. "Aaja" means "today" in Nepali.

## Put it online

1. Put these files in a GitHub repository. `wrangler.jsonc` must be at the top level, not inside another folder. A private repository works.
2. Sign up at https://dash.cloudflare.com and open **Workers & Pages**.
3. Choose **Create application**, then the option to import a Git repository, and pick yours.
4. Name the project `test-aaja`, the same as in `wrangler.jsonc`. Leave the build command empty and the deploy command as `npx wrangler deploy`. Select **Deploy**.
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

## Widget, offline reminders and Siri on iPhone

The steps and the copy buttons are in the app under Settings. Open Settings on the iPhone itself.

The widget uses the free Scriptable app. Each time iOS refreshes it, it also sets the reminders for today and tomorrow on the phone, so they ring without internet. iOS decides how often that is. Open the script in Scriptable to refresh at once.

## Without internet

Open the app once with internet first. After that you can add, change, finish and plan tasks and tick habits offline. Changes are saved on the device and sent when you are back online. Only the AI needs internet; text for the AI waits and is sorted later.

## What it does each day (change the times in Settings)

- 07:00 plans your day
- Before a task with a set time, and when a planned task should start: a reminder
- 20:00 shows what is left to finish tonight
- 23:00 last call for anything unfinished, which then moves to tomorrow
- Saturday 19:00 weekly review

Goals get new tasks once a week, with the morning plan. Each morning also picks a top 3. After 3 timed tasks, plans use the time things really take you.

A day counts toward your streak when you finish at least one task.

## Keep it private

Never put your password or keys in these files. If you change `APP_PASSWORD`, every device is signed out. With an AI key, your tasks are sent to that AI service. Google may use what you send on its free tier to improve its products.

## The code

- `public/shared/`: the rules for tasks, plans, reminders, goals and habits. The server and the phone run the same files
- `src/worker.js`: sign-in, saving and the alarm that sends reminders
- `src/push.js`: notifications
- `src/ai.js`: the AI instructions and models
- `public/`: how the app looks and behaves. `offline.js` handles working without internet, `iphone-widget.js` is the widget
