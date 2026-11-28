# Use the UBI 10 minimal base image
FROM registry.access.redhat.com/ubi10/ubi-minimal

LABEL MAINTAINER=thomas.fuerer@fh-hagenberg.at

# Install NGINX and other required packages
RUN microdnf install -y nginx && microdnf clean all

# Copy the index.html file to the NGINX HTML root directory
COPY index.html /usr/share/nginx/html/

# Expose port 80 for HTTP traffic
EXPOSE 80

# Start NGINX when the container starts
CMD ["nginx", "-g", "daemon off;"]