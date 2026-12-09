# page.sh name -> wraps name.js into name.html
n=$1
cat > $n.html <<HTML
<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#000}svg{display:block}</style></head>
<body><svg id="s" xmlns="http://www.w3.org/2000/svg" width="1440" height="900" viewBox="0 0 1440 900"></svg>
<script src="common.js"></script><script src="$n.js"></script></body></html>
HTML
