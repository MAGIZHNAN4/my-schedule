# My Schedule

A schedule website with a class timetable, daily planner, exam study plan and calendar. Each person creates an account and sees only their own schedule.

Built with plain HTML, CSS and JavaScript, Vercel functions and a Turso database. There is nothing to install or build.

## Put it online

1. Create a new GitHub repository and upload **all** these files, keeping the `api` folder.
2. In Vercel, choose **Add New → Project** and import the repository. Leave the build settings as they are.
3. Add two environment variables:
   - `TURSO_DATABASE_URL`: the database address that starts with `libsql://`
   - `TURSO_AUTH_TOKEN`: a read and write token for that database
4. Press **Deploy**. Open the site and create an account.

The database tables (names start with `sched_`) are created automatically. Never put the token in any file or upload it to GitHub.

## Files

| File | What it does |
|---|---|
| `index.html` | The page |
| `styles.css` | Colours and layout |
| `app.js` | Screens and buttons |
| `api/auth.js` | Sign up, log in, log out |
| `api/items.js` | Save classes, tasks, exams and events |
| `api/_lib.js` | Database connection and login checks |
| `vercel.json` | Server region (Mumbai) and security headers |

## Good to know

- Anyone who can open the website can create an account.
- There is no password reset.
- Passwords are stored only as salted hashes. After 10 wrong tries, login for that username pauses for 15 minutes.
- There are no phone notifications. Reminders show on the Today page when you open it.
- Opening `index.html` directly from your computer will not work, because saving needs the server.
