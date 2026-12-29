FROM public.ecr.aws/docker/library/node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY lib/github ./lib/github
RUN npx esbuild lib/github/action/handler.ts --bundle --platform=node --target=node22 --outfile=out/index.js

FROM public.ecr.aws/lambda/nodejs:22
RUN dnf install -y git-core && dnf clean all
COPY --from=build /app/out/index.js ./
CMD ["index.handler"]
