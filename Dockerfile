FROM node:20-alpine

WORKDIR /app

COPY . .
# Installed from the lockfiles, never resolved again; the postinstall of package.json then finds
# nothing left to install in client
RUN yarn --cwd client install --frozen-lockfile
RUN yarn install --frozen-lockfile
# Check package.json for postinstall scripts

WORKDIR /app
CMD ["yarn", "standalone"]
