#!/bin/bash
cd /sdcard/evocards.sy
git add .
git commit -m "تحديث $(date +%F_%H:%M)"
git push

