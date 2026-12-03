# RESCUE-1 · Autonomous AI Drowning Rescue Robot (3D Simulation)

روبوت إنقاذ ذكي من الغرق بدون تدخل بشري: كاميرات على الشاطئ بموديل AI بتعمل سكان لكل الموجودين، ولما تكتشف حالة غرق الروبوت بيروح للغريق بسرعة ويرفعه ويوصله بر الأمان.

Live demo: https://mohamed3lio.github.io/rescue-robot-3d-simulation/

![preview](preview.png)

## What it simulates
- Beach, animated sea with waves, day / sunset / night, storm with rain and lightning
- 4 pole cameras with scan cones running an AI detector (bounding boxes, confidence, labels)
- A swimmer starts drowning, the nearest camera locks on and raises the alarm
- RESCUE-1 amphibious robot launches from its dock, drives across the sand, crosses the surf, lowers a rescue cradle, lifts the victim and returns to an ambulance and medics
- Live HUD: mission progress %, distance, ETA, speed, event log and a radar minimap

## Controls
Keys 1-6 switch camera (cinematic, free orbit, chase, AI cam POV, top, close-up). Space triggers a drowning. Panel sliders: sun, wave height, storm, crowd size, robot speed, auto events, AI overlay, slow motion.

## Run
Open `index.html` through any static server. To rebuild: `npm i three esbuild && npx esbuild main.js --bundle --minify --outfile=bundle.js`

Built with Three.js.
