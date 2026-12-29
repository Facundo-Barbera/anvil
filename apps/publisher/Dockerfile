FROM public.ecr.aws/lambda/nodejs:22
RUN dnf install -y git-core && dnf clean all
COPY dist/index.js ./
CMD ["index.handler"]
