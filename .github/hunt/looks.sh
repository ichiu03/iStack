N=$1; W=$2; RUNS=$3; cd $(dirname $0); a=0; o=0
for i in $(seq $RUNS); do timeout -s KILL 40 $N victim.mjs 12 2>/dev/null & t=$!; for k in 1 2 3; do $N looker.ts $W 11 >> looks.$W.txt 2>&1 & done; wait $t; c=$?; [ $c = 134 ] && a=$((a+1)) || { [ $c = 0 ] && o=$((o+1)) || echo "exit $c"; }; wait; done
echo "$W: $a aborted, $o fine of $RUNS"; awk '{n+=$2} END {print n, "looks"}' looks.$W.txt
