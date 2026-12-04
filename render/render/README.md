# Cinematic video render (RESCUE-1)

film.py draws the whole 62.5 s, 1280x720, 24 fps cinematic video procedurally (pycairo + numpy + Pillow). Captions and title text are in the CAPS / TITLE lists inside it.

Needs: python3, pycairo, numpy, Pillow, ffmpeg, Noto Sans Arabic fonts.

Preview frames: `python3 film.py still 20 35 50`  (writes /tmp/still_<t>.png)
Render frames a..b as raw rgb: `python3 film.py render 0 500 /dev/stdout | ffmpeg -f rawvideo -pix_fmt rgb24 -s 1280x720 -r 24 -i - -c:v libx264 -pix_fmt yuv420p seg.mp4`
Render in chunks (0-500, 500-1000, 1000-1500), concat them, then mux the voice-over/music track (the audio is not in this folder).

Robot lanes: PLAN_OUT and PLAN_BACK pick a smooth curve that stays at least CLEAR (5 m) from every swimmer.
