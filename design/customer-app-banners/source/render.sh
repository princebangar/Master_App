# render.sh name -> name.png (1440x900)
sh page.sh $1
google-chrome --headless=new --disable-gpu --hide-scrollbars --no-sandbox --force-device-scale-factor=1 --window-size=1440,900 --virtual-time-budget=3000 --screenshot=$PWD/$1.png file://$PWD/$1.html >/dev/null 2>&1
ls -la $1.png | awk '{print $5, $9}'
