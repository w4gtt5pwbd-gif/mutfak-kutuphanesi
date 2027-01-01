# Mutfak Kütüphanesi

iPad-first installable web app for the recipe archive. Recipe records remain in Supabase; this repository contains only public app code.

## Current backend
- Supabase project: `uifcfvfowzhegpdrodxv`
- URL: `https://uifcfvfowzhegpdrodxv.supabase.co`
- Frontend uses the public publishable key only. Never add a service-role or secret key here.

## Important setup still required
1. In Supabase Auth URL Configuration, add the deployed GitHub Pages URL to Site URL and Redirect URLs.
2. Keep sign-ups disabled / invite-only. The app uses existing-user email magic-link sign-in (`shouldCreateUser: false`).
3. Configure least-privilege RLS policies for the four migrated tables. Do not make the recipe tables publicly writable. The app will show a permission error until the approved account's access policies and table grants are configured.
4. In GitHub, check Settings → Pages and confirm the workflow deployment is enabled.

## Tables
- recipes
- recipe_ingredients
- recipe_steps
- meal_plan_items

## Limitations in this first scaffold
- YouTube thumbnails are inferred from the video URL.
- Instagram and Telegram metadata/image extraction is not yet implemented.
- Add-by-link currently saves the link and the entered title; ingredient/step parsing is a follow-up task.
- The iOS share sheet does not reliably support PWA web share targets. A dedicated iOS Shortcut/share action may be needed for direct share-sheet import.

## Deploy
GitHub Actions deploys the static app to GitHub Pages on each push to `main`. Enable Pages with **GitHub Actions** as the build source if GitHub has not enabled it automatically.