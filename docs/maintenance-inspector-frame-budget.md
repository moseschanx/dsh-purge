# Inspector's Cordis tree snapshot exceeds budget

Some Inspector builds prune by payload size, but when writing state they count topic, timestamps, and the rest along with it. When the tree is near the byte limit, the write may still exceed the limit even if pruning succeeded.

The host and renderer each reserve 1 KiB for the record envelope. If the Cordis tree is still rejected for exceeding the state budget, the buffer keeps the previous frame and the next update can still be published. Overruns on other topics, collector errors, serialization errors, and listener exceptions continue to be reported with the host's original semantics. The implementation only matches the overrun branch after rollback and does not wrap the whole publish callback.

The regression tests exercise the buffer's methods, covering normal enqueue, keeping the old value after an overrun, retracting when there is no old value, overruns on other topics, and exception propagation. Run `node --test test/inspector-budget.test.mjs`.
