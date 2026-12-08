FROM node:22-slim

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY public ./public

RUN npm run build

RUN mkdir -p /app/data /app/uploads

EXPOSE 4000

CMD ["npm", "start"]
