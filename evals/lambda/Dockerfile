FROM public.ecr.aws/lambda/nodejs:24
COPY code-based-eval-handler.mjs bounded-handler.mjs invocation.mjs ${LAMBDA_TASK_ROOT}/
CMD ["bounded-handler.handler"]
