.PHONY: help install test typecheck check clean

help:
	@printf 'Targets:\n'
	@printf '  make install    Install dev dependencies (npm install)\n'
	@printf '  make test       Run the test suite (node --test)\n'
	@printf '  make typecheck  Type-check extensions, core, and tests\n'
	@printf '  make check      Type-check and run tests\n'
	@printf '  make clean      Remove node_modules\n'

install:
	npm install

test:
	npm test

typecheck:
	npm run typecheck

check:
	npm run check

clean:
	rm -rf node_modules
