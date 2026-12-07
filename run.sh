#!/bin/bash
# Start the inbox server if port 8095 is not answering. Safe to re-run.
cd /data/home/inbox || exit 1
if curl -s -o /dev/null --max-time 3 http://127.0.0.1:8095/; then echo "inbox already up on 8095"; exit 0; fi
setsid nohup node server.js < /dev/null >> /data/home/inbox/inbox.log 2>&1 &
for i in $(seq 15); do curl -s -o /dev/null --max-time 2 http://127.0.0.1:8095/ && { echo "inbox up on 8095"; exit 0; }; sleep 1; done
echo "inbox did not start; see /data/home/inbox/inbox.log"; exit 1
