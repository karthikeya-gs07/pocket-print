# Designing print templates in Figma

A template is a Figma frame exported as SVG. Pocket Print fills in the blanks and prints it.

## 1. Set up the frame
- Make a frame **384 px wide** (A6 paper). Use 576 px if your printer is the wider A6+ model. Make it as tall as you like.
- Give it a **white** fill. The printer prints only black: anything darker than mid-grey becomes black and anything lighter disappears. If you want grey shading or photos, set **Effect** to Smooth or Pattern in the app. Use **Test print** on the home screen to see how each one looks on your printer.
- Use bold, simple shapes. Lines under 2 px may print faintly.

## 2. Add fill-in fields
- **Text field:** put a text layer whose content is the field name in double braces, like `{{name}}`, `{{task 1}}` or `{{message}}`. The app shows a box for each one.
  - `{{date}}` and `{{time}}` are pre-filled with the current date and time. You can still edit them.
  - The same field used twice is filled in both places.
  - Fields don't wrap onto new lines, so use one layer per line (for example `{{line 1}}`, `{{line 2}}`).
- **QR code field:** draw a square rectangle where the QR code should go and **name the layer** `qr_something`, for example `qr_link`. The app adds a "link (QR code)" box and draws the QR code in that square.
- Everything else (shapes, icons, logos, fixed text) prints as designed.

## 3. Add options (sliders and switches)
Options come from **layer names**, so they're set up in Figma like everything else.

- **Repeat (a slider):** put one row in a group or frame and name it `repeat_task` (any name after `repeat_`). The app shows a "Number of tasks" slider from 1 to 20, copies the row that many times, and moves everything below it down.
  - Give the row frame a fill (white is fine) that includes the gap to the next row. **The frame's height is the row spacing.**
  - Fields inside get numbered automatically: `{{task}}` becomes boxes named Task 1, Task 2 and so on.
- **On/off (a switch):** name a group or frame `opt_footer` (any name after `opt_`). The app shows a "Show footer" switch. Turning it off hides that part. The space it used stays blank.

The To-do list sample has `repeat_task` and `opt_footer`. The Note sample has `repeat_line`, `opt_header` and `opt_footer`.

## 4. Export
1. Select the frame and choose **Export → SVG**.
2. Under the export settings (the `…` menu), **untick "Outline text"**, or the fields can't be filled in. **Tick "Include 'id' attribute"**, or the QR code, repeat and on/off layers won't be found.
3. Export.

**Fonts:** your fixed text prints in the font you designed with only if the phone or computer has that font. Otherwise it falls back to a similar one. To lock the look of fixed text, convert it to outlines (right-click → Outline stroke / Flatten). Leave the `{{fields}}` as live text.

## 5. Get it into the app
- **Just on one phone or computer:** Template tab → **Import from Figma**. It's saved in that browser only.
- **On the website for every device:** copy the `.svg` into the `templates/` folder and add a line to `templates/index.json`:
  ```json
  { "name": "Shopping list", "file": "shopping-list.svg" }
  ```
  Then re-publish the site.
