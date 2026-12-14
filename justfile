default:
    @just --list

dev:
    npm run dev

build:
    node scripts/build.mjs

test:
    node --test tests/*.test.mjs

check:
    node -e 'require("typescript/lib/tsc")'

verify: check test build

deploy: test build
    node scripts/deploy.mjs
