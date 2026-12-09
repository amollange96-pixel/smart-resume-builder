.PHONY: install lint test build ci docker-build docker-up docker-down monitoring-up k8s-apply

install:
	npm ci

lint:
	npm run lint

test:
	npm test

build:
	npm run build

ci: lint test build

docker-build:
	docker build -t resumeai:latest .

docker-up:
	docker compose up -d --build

docker-down:
	docker compose down

monitoring-up:
	docker compose --profile monitoring up -d --build

k8s-apply:
	kubectl apply -f k8s/namespace.yaml
	kubectl apply -f k8s/configmap.yaml
	kubectl apply -f k8s/deployment.yaml
	kubectl apply -f k8s/service.yaml
	kubectl apply -f k8s/hpa.yaml
