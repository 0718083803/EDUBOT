#!/bin/bash
# Stops only the EDUBOT test server listening on port 3079 (started by this test).
for pid in $(netstat -ano | grep -E "127.0.0.1:3079|0.0.0.0:3079|\[::\]:3079" | grep LISTENING | awk '{print $NF}' | sort -u); do
  taskkill //PID "$pid" //T //F >/dev/null 2>&1 && echo "stopped $pid"
done
