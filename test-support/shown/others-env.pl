# Asks the Mac's kernel for one program's words and environment, as `ps -E` does, without `ps`: that is setuid, so
# it can't start behind a lock, and says nothing of what the lock itself keeps in. Words: 49 (KERN_PROCARGS2) or 38
# (KERN_PROCARGS), and the program's id. Give it only a program the test itself started, with a made-up
# value in its environment: never a real one's. Only for a Mac: the call's number is another call elsewhere.
$^O eq "darwin" or die "only for a Mac\n";
my ($which, $pid) = map { int } @ARGV;
my $size = 1 << 20;
my ($name, $room, $filled) = (pack("i3", 1, $which, $pid), "\0" x $size, pack("Q", $size));
syscall(202, $name, 3, $room, $filled, 0, 0) == 0 or die "refused: $!\n";
my $found = substr($room, 0, unpack("Q", $filled));
$found =~ tr/\0/\n/;
print $found;
