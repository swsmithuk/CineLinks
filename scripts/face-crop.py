#!/usr/bin/env python3
"""Square-crop an actor photo around their face (used by photo-coverage.mjs).

    python3 -I scripts/face-crop.py IN OUT SIZE MODE [MIN_SIDE]

MODE "strict": the photo must show exactly one prominent face (no face, or a
group, is refused). MODE "loose": a group is refused, but a photo where no
face is found is still cropped (top of a portrait, centre of a landscape).
MODE "top" or "center": no face detection; a plain crop (set in an override
when the detector picks the wrong spot).
MIN_SIDE (optional): refuse a crop whose square in the source is smaller than
this many pixels (keeps upscaled, blurry crops out of The Daily Screen Test).
Prints JSON: {"ok": true, "faces": n} or {"ok": false, "reason": "..."}.
Local OpenCV Haar cascades only: no network, no AI service.
Needs: pip install opencv-python-headless==4.10.0.84
"""
import json
import sys

import cv2


def main():
    src, out, size, mode = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
    global MIN_SIDE
    MIN_SIDE = int(sys.argv[5]) if len(sys.argv) > 5 else 0
    img = cv2.imread(src, cv2.IMREAD_COLOR)
    if img is None:
        return {"ok": False, "reason": "unreadable image"}
    h, w = img.shape[:2]
    if min(w, h) < size:
        return {"ok": False, "reason": f"too small ({w}x{h})"}
    if mode in ("top", "center"):
        side = min(w, h)
        x = (w - side) // 2
        y = 0 if mode == "top" else (h - side) // 2
        return write(img[y : y + side, x : x + side], out, size, 0)
    gray = cv2.equalizeHist(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY))
    # Commons thumbnails are small: detect on a 2x copy so smaller faces register.
    scale = 2 if min(w, h) < 500 else 1
    big = cv2.resize(gray, (w * scale, h * scale), interpolation=cv2.INTER_CUBIC) if scale > 1 else gray
    min_face = max(20, int(min(w, h) * scale * 0.08))
    faces = []
    # Most reliable first; the others only when it finds nothing (profiles, glasses).
    for model, neighbours in (("frontalface_alt2", 6), ("frontalface_default", 8), ("profileface", 6)):
        cascade = cv2.CascadeClassifier(cv2.data.haarcascades + f"haarcascade_{model}.xml")
        found = cascade.detectMultiScale(big, scaleFactor=1.08, minNeighbors=neighbours, minSize=(min_face, min_face))
        if model == "profileface" and len(found) == 0:
            # Faces turned the other way: mirror the image.
            found = [(big.shape[1] - x - fw, y, fw, fh) for x, y, fw, fh in cascade.detectMultiScale(cv2.flip(big, 1), scaleFactor=1.08, minNeighbors=neighbours, minSize=(min_face, min_face))]
        if len(found):
            faces = [tuple(int(v / scale) for v in f) for f in found]
            break
    faces = sorted(faces, key=lambda f: -f[2])
    # Prominent faces: at least 60% the size of the largest (background faces are smaller).
    prominent = [f for f in faces if faces and f[2] >= 0.6 * faces[0][2]]
    if len(prominent) > 1:
        return {"ok": False, "reason": f"group photo ({len(prominent)} faces)"}
    if prominent and prominent[0][2] < 0.1 * w and mode == "strict":
        return {"ok": False, "reason": "face too small"}
    if not prominent and mode == "strict":
        return {"ok": False, "reason": "no face found"}

    if prominent:
        fx, fy, fw, fh = prominent[0]
        side = min(w, h, int(fw * 2.6))
        cx, cy = fx + fw / 2, fy + fh / 2
        x = int(min(max(cx - side / 2, 0), w - side))
        y = int(min(max(cy - side * 0.42, 0), h - side))
    else:
        side = min(w, h)
        x = (w - side) // 2
        y = 0 if h > w * 1.1 else (h - side) // 2
    return write(img[y : y + side, x : x + side], out, size, len(prominent))


MIN_SIDE = 0


def write(square, out, size, faces):
    if square.shape[0] < MIN_SIDE:
        return {"ok": False, "reason": f"crop too small ({square.shape[0]}px)"}
    crop = cv2.resize(square, (size, size), interpolation=cv2.INTER_AREA if square.shape[0] >= size else cv2.INTER_CUBIC)
    if not cv2.imwrite(out, crop, [cv2.IMWRITE_WEBP_QUALITY, 72 if size <= 160 else 76]):
        return {"ok": False, "reason": "could not write"}
    return {"ok": True, "faces": faces}


if __name__ == "__main__":
    print(json.dumps(main()))
